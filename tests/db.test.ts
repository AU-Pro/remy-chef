import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { readFileSync, rmSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { openDatabase, withTransaction } from "../apps/server/src/db"
import { initializeSeed } from "../apps/server/src/db/seed"
import { setup, snapshot, temp } from "./support"
describe("2 · 迁移、索引、参数绑定与事务", () => {
  it("STRICT、CHECK、部分唯一索引与先派发后绑定", async (t) => {
    const { db, make, req } = setup(t)
    assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, 5)
    for (const table of db
      .prepare("PRAGMA table_list")
      .all()
      .filter((r) => !String(r.name).startsWith("sqlite_")))
      assert.equal(table.strict, 1)
    const p = await req("POST", "/projects", { name: "编辑者的 'A' 项目" }, 201)
    const n = await make("task", "测试", p.id)
    const text = 'O\'Brien 的 "双引号" 和 -- 注释'
    assert.equal(
      (
        await req("PATCH", "/nodes/" + n.id, {
          bodyMd: text,
          expectedBodyRevision: 1,
        })
      ).bodyMd,
      text,
    )
    const indexes = db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='index' AND sql LIKE '%WHERE%'",
      )
      .all()
      .map((r) => r.name)
    for (const name of [
      "main_active",
      "t3_active_thread",
      "t3_active_stage_writer",
      "t3_dispatch_code",
      "event_external",
      "unique_merge",
      "unique_derive",
    ])
      assert.ok(indexes.includes(name))
    const link = db.prepare(
      "INSERT INTO t3_thread_links(id,stream_id,environment_id,t3_thread_id,dispatch_code,is_stage_writer) VALUES(?,?,'local',?,?,?)",
    )
    link.run("a", n.streamId, null, "dispatch-A", 1)
    assert.throws(() => link.run("b", n.streamId, null, "dispatch-A", 0))
    assert.throws(() => link.run("b", n.streamId, null, null, 0))
    assert.throws(() => link.run("b", n.streamId, "b", null, 1))
    db.prepare(
      "UPDATE t3_thread_links SET t3_thread_id='thread-A',sync_state='synced' WHERE id='a'",
    ).run()
    assert.throws(() => link.run("b", n.streamId, "thread-A", null, 0))
    db.exec(
      "UPDATE t3_thread_links SET detached_at='2026-01-01T00:00:00Z' WHERE id='a'",
    )
    link.run("b", n.streamId, "thread-A", null, 1)
    assert.throws(() =>
      db.exec("UPDATE t3_thread_links SET pending_request_count=-1"),
    )
    assert.throws(() => db.exec("UPDATE nodes SET status='completed'"))
    assert.throws(() =>
      db.exec('UPDATE board_columns SET bound_stages_json=\'["plan","plan"]\''),
    )
    assert.throws(() =>
      db
        .prepare(
          "INSERT INTO task_work_streams(id,task_node_id,kind,title,position,required,stage) VALUES('bad',?,'main','m',0,1,'clarify')",
        )
        .run(n.id),
    )
    const s = snapshot(db)
    assert.throws(
      () =>
        withTransaction(db, () => {
          db.exec("UPDATE projects SET name='rollback'")
          withTransaction(db, () => 1)
        }),
      /嵌套/,
    )
    assert.deepEqual(snapshot(db), s)
  })
  it("文件库 WAL、重复启动以及外键一致", (t) => {
    const dir = temp(),
      path = join(dir, "work.sqlite")
    t.after(() => rmSync(dir, { recursive: true }))
    const a = openDatabase(path)
    initializeSeed(a)
    const s = snapshot(a)
    a.close()
    const b = openDatabase(path)
    initializeSeed(b)
    assert.equal(b.prepare("PRAGMA journal_mode").get()!.journal_mode, "wal")
    assert.equal(b.prepare("PRAGMA busy_timeout").get()!.timeout, 5000)
    assert.deepEqual(b.prepare("PRAGMA foreign_key_check").all(), [])
    assert.deepEqual(snapshot(b), s)
    b.close()
  })
  for (const version of [0, 1, 2, 3, 4]) it(`真实 v${version} 文件升级到 v5，可重复打开`, (t) => {
    const dir = temp(), path = join(dir, "old.sqlite")
    t.after(() => rmSync(dir, { recursive: true }))
    const old = new DatabaseSync(path)
    for (const migration of ["001", "002", "003", "004"].slice(0, version))
      old.exec(readFileSync(new URL(`../apps/server/src/db/${migration}.sql`, import.meta.url), "utf8"))
    if (version) old.exec(`
      INSERT INTO projects(id,name,kind) VALUES('p','旧项目','code');
      INSERT INTO nodes(id,node_kind,title,x,y) VALUES('old','idea','迁移前',0,0);
      INSERT INTO nodes(id,node_kind,title,x,y,project_id,board_column_id,board_position,global_board_column_id,global_board_position)
        VALUES('task','task','历史任务',0,0,'p','global_inbox',0,'global_inbox',0);
      INSERT INTO task_work_streams(id,task_node_id,kind,title,position,required,stage)
        VALUES('s','task','main','主线',0,1,'clarify');
      INSERT INTO t3_thread_links(id,stream_id,t3_thread_id,is_stage_writer) VALUES('l','s','legacy',1);`)
    old.close()
    for (let i = 0; i < 2; i++) {
      const db = openDatabase(path)
      assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, 5)
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
      if (version) {
        assert.deepEqual(Object.values(db.prepare("SELECT icon,color,default_t3_engine_json FROM projects").get()!), [null, null, null])
        assert.equal(db.prepare("SELECT dispatch_engine_json FROM t3_thread_links").get()!.dispatch_engine_json, null)
        assert.throws(() => db.exec("UPDATE projects SET color='unknown'"), /CHECK/)
        for (const bad of ["bad", "true", "[]", "null", "1"]) {
          assert.throws(() => db.prepare("UPDATE projects SET default_t3_engine_json=?").run(bad), /CHECK/)
          assert.throws(() => db.prepare("UPDATE t3_thread_links SET dispatch_engine_json=?").run(bad), /CHECK/)
        }
        const row = db.prepare("SELECT * FROM nodes WHERE id='old'").get()!
        assert.equal(row.title, "迁移前")
        assert.equal(row.card_color, null)
        assert.throws(() => db.exec("UPDATE nodes SET card_color='info'"), /CHECK/)
      }
      db.close()
    }
  })
  it("005 最后一列冲突时连同 004 及项目字段整体回滚", (t) => {
    const dir = temp(), path = join(dir, "rollback.sqlite")
    t.after(() => rmSync(dir, { recursive: true }))
    const before = new DatabaseSync(path)
    for (const migration of ["001", "002", "003"])
      before.exec(readFileSync(new URL(`../apps/server/src/db/${migration}.sql`, import.meta.url), "utf8"))
    before.exec("ALTER TABLE t3_thread_links ADD COLUMN dispatch_engine_json TEXT")
    const schema = before.prepare("SELECT * FROM sqlite_schema").all()
    before.close()
    assert.throws(() => openDatabase(path), /duplicate column name/)
    const after = new DatabaseSync(path)
    assert.equal(after.prepare("PRAGMA user_version").get()!.user_version, 3)
    assert.deepEqual(after.prepare("SELECT * FROM sqlite_schema").all(), schema)
    after.close()
  })
  it("v3 失败时回滚同次启动的 v2 迁移", (t) => {
    const path = join(temp(), "rollback.sqlite")
    t.after(() => rmSync(join(path, ".."), { recursive: true }))
    const before = new DatabaseSync(path)
    before.exec(readFileSync(new URL("../apps/server/src/db/001.sql", import.meta.url), "utf8"))
    before.exec("ALTER TABLE nodes ADD COLUMN card_color TEXT")
    before.close()
    assert.throws(() => openDatabase(path), /duplicate column name/)
    const after = new DatabaseSync(path)
    assert.equal(after.prepare("PRAGMA user_version").get()!.user_version, 1)
    assert.equal(after.prepare("SELECT 1 FROM sqlite_schema WHERE name='md_drafts'").get(), undefined)
    after.close()
  })
  it("连续迁移中途失败会回滚，也会拒绝未知版本", (t) => {
    const dir = temp(), path = join(dir, "migration.sqlite")
    t.after(() => rmSync(dir, { recursive: true }))
    const before = new DatabaseSync(path)
    before.exec("CREATE TABLE md_drafts(id TEXT PRIMARY KEY)")
    before.close()
    assert.throws(() => openDatabase(path), /md_drafts already exists/)

    const after = new DatabaseSync(path)
    assert.equal(after.prepare("PRAGMA user_version").get()!.user_version, 0)
    assert.deepEqual(Object.keys(snapshot(after)), ["md_drafts"])
    after.exec("PRAGMA user_version=6")
    after.close()
    assert.throws(() => openDatabase(path), /不支持此数据库版本/)
  })
})
