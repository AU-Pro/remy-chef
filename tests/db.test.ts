import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { readFileSync, rmSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { openDatabase, withTransaction } from "../apps/server/src/db"
import { initializeSeed } from "../apps/server/src/db/seed"
import { board } from "../apps/server/src/domain/placement"
import { setup, snapshot, temp } from "./support"

const addedFields = { border_width: 0, border_color: null, archive_source: null, archive_order: null }

function oldDatabase(path: string, version: number) {
  const db = new DatabaseSync(path)
  for (let i = 1; i <= version; i++) {
    const name = String(i).padStart(3, "0")
    db.exec(readFileSync(new URL(`../apps/server/src/db/${name}.sql`, import.meta.url), "utf8"))
  }
  // Before v10 the migration runner, not 009.sql, wrote this version.
  if (version === 9) db.exec("PRAGMA user_version=9")
  return db
}

describe("2 · 迁移、索引、参数绑定与事务", () => {
  it("STRICT、CHECK、部分唯一索引与先派发后绑定", async (t) => {
    const { db, make, req } = setup(t)
    assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, 11)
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
    db.exec("UPDATE nodes SET importance=6,urgency=6,card_wash='deeper'")
    for (const field of ["importance", "urgency"]) {
      for (const value of [-1, 7, 1.5])
        assert.throws(() => db.prepare(`UPDATE nodes SET ${field}=?`).run(value))
    }
    assert.throws(() => db.exec("UPDATE nodes SET card_wash='invalid'"), /CHECK/)
    for (const width of [-1, 5, 1.5, null])
      assert.throws(() => db.prepare("UPDATE nodes SET border_width=?").run(width))
    assert.throws(() => db.exec("UPDATE nodes SET archive_source='invalid'"), /CHECK/)
    assert.throws(() => db.exec("UPDATE nodes SET card_color='teal'"), /CHECK/)
    assert.throws(() => db.exec("UPDATE nodes SET board_position=NULL"), /CHECK/)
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
  for (const version of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) it(`真实 v${version} 文件升级到 v11，可重复打开`, (t) => {
    const dir = temp(), path = join(dir, "old.sqlite")
    t.after(() => rmSync(dir, { recursive: true }))
    const old = oldDatabase(path, version)
    if (version) old.exec(`
      INSERT INTO projects(id,name,kind) VALUES('p','旧项目','code');
      INSERT INTO nodes(id,node_kind,title,x,y) VALUES('old','idea','迁移前',0,0);
      INSERT INTO nodes(id,node_kind,title,x,y,project_id,board_column_id,board_position,global_board_column_id,global_board_position)
        VALUES('task','task','历史任务',0,0,'p','global_inbox',0,'global_inbox',0);
      INSERT INTO task_work_streams(id,task_node_id,kind,title,position,required,stage)
        VALUES('s','task','main','主线',0,1,'clarify');
      INSERT INTO activity_events(id,node_id,actor_kind,actor_id,source,type,payload_json)
        VALUES ('a','task','human','test','http','created','{}'),
               ('b','old','human','test','http','created','{}'),
               ('c',NULL,'human','test','http','unlinked','{}');
      INSERT INTO t3_thread_links(id,stream_id,t3_thread_id,is_stage_writer) VALUES('l','s','legacy',1);`)
    if (version === 5) old.exec(`
      INSERT INTO nodes(id,node_kind,title,x,y) VALUES('other','proposal','提案',500,0);
      INSERT INTO node_edges(id,source_node_id,target_node_id,relation,is_visual_only)
        VALUES('ref','old','other','reference',1),('split','old','other','split',0);
    `)
    if (version === 4) old.exec(`
      UPDATE t3_thread_links SET dispatch_project='/old',dispatch_code='old-code',dispatch_base_ref='main'
    `)
    if (version === 7) old.exec(`
      UPDATE projects SET icon='旧',color='rose';
      UPDATE nodes SET card_color='warning' WHERE id='task';
    `)
    if (version === 6) old.exec(`
      UPDATE projects SET description='保留描述';
      UPDATE t3_thread_links SET dispatch_worktree=0,dispatch_directory='/existing';
    `)
    old.close()
    for (let i = 0; i < 2; i++) {
      const db = openDatabase(path)
      assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, 11)
      assert.equal(db.prepare("PRAGMA foreign_keys").get()!.foreign_keys, 1)
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
      const table = db.prepare("PRAGMA table_list('nodes')").get()!
      assert.deepEqual([table.ncol, table.strict], [33, 1])
      assert.deepEqual(db.prepare("PRAGMA foreign_key_list(nodes)").all()
        .map((fk) => [fk.from, fk.table, fk.to, fk.on_delete]).sort(), [
        ["board_column_id", "board_columns", "id", "RESTRICT"],
        ["canvas_frame_id", "canvas_frames", "id", "SET NULL"],
        ["global_board_column_id", "board_columns", "id", "RESTRICT"],
        ["project_id", "projects", "id", "NO ACTION"],
      ])
      assert.deepEqual(db.prepare(`SELECT name FROM sqlite_schema
        WHERE type='index' AND tbl_name='nodes' AND sql IS NOT NULL ORDER BY name`).all().map((r) => r.name),
      ["active_project", "frame_members", "global_board", "project_board"])
      assert.deepEqual(db.prepare(`SELECT name FROM sqlite_schema
        WHERE type='trigger' AND tbl_name='board_columns' ORDER BY name`).all().map((r) => r.name),
      ["validate_bindings_0", "validate_bindings_1"])
      assert.equal(db.prepare("SELECT count(node_id) n FROM activity_events").get()!.n, version ? 2 : 0)
      assert.deepEqual(db.prepare("SELECT node_id FROM activity_events ORDER BY id").all().map((row) => row.node_id),
        version ? ["task", "old", null] : [])
      if (version === 6) {
        assert.equal(db.prepare("SELECT description FROM projects").get()!.description, "保留描述")
        const link = db.prepare("SELECT * FROM t3_thread_links").get()!
        assert.equal(link.dispatch_worktree, 0)
        assert.equal(link.dispatch_directory, "/existing")
      }
      if (version === 5) {
        const edges = db.prepare("SELECT source_side,target_side FROM node_edges").all()
        assert.deepEqual(edges.map((e) => [e.source_side, e.target_side]), [["right", "left"], ["right", "left"]])
        assert.throws(() => db.exec("UPDATE node_edges SET target_side='center'"), /CHECK/)
        assert.throws(() => db.exec("UPDATE node_edges SET source_side=NULL"), /NOT NULL/)
      }
      if (version === 4) {
        assert.equal(db.prepare("SELECT description FROM projects").get()!.description, null)
        const link = db.prepare("SELECT * FROM t3_thread_links").get()!
        assert.equal(link.dispatch_directory, "/old")
        assert.equal(link.dispatch_base_ref, "main")
        assert.equal(link.dispatch_worktree, 1)
        assert.equal(link.dispatch_branch, null)
        assert.throws(() => db.exec("UPDATE t3_thread_links SET dispatch_worktree=2"), /CHECK/)
      }
      if (version) {
        const legacy = version === 7
        assert.deepEqual(Object.values(db.prepare("SELECT icon,identity_color,default_t3_engine_json FROM projects").get()!),
          legacy ? ["旧", "rose", null] : [null, null, null])
        assert.equal(db.prepare("SELECT mark_color FROM nodes WHERE id='task'").get()!.mark_color, legacy ? "warning" : null)
        assert.equal(db.prepare("SELECT icon FROM nodes WHERE id='task'").get()!.icon, null)
        assert.equal(db.prepare("SELECT dispatch_engine_json FROM t3_thread_links").get()!.dispatch_engine_json, null)
        assert.throws(() => db.exec("UPDATE projects SET color='unknown'"), /CHECK/)
        for (const bad of ["bad", "true", "[]", "null", "1"]) {
          assert.throws(() => db.prepare("UPDATE projects SET default_t3_engine_json=?").run(bad), /CHECK/)
          assert.throws(() => db.prepare("UPDATE t3_thread_links SET dispatch_engine_json=?").run(bad), /CHECK/)
        }
        const row = db.prepare("SELECT * FROM nodes WHERE id='old'").get()!
        assert.equal(row.title, "迁移前")
        assert.deepEqual([row.border_width, row.border_color, row.archive_source, row.archive_order], [0, null, null, null])
        assert.equal(row.card_color, null)
        assert.throws(() => db.exec("UPDATE nodes SET card_color='info'"), /CHECK/)
      }
      db.close()
    }
  })
  it("009 保留非连续 rowid 和旧列值，16 组坐标只映射一次，配色深浅留空", (t) => {
    const dir = temp(), path = join(dir, "coordinates.sqlite")
    t.after(() => rmSync(dir, { recursive: true }))
    const old = oldDatabase(path, 8)
    const insert = old.prepare(`INSERT INTO nodes(rowid,id,node_kind,title,x,y,importance,urgency,
      target_version,body_md,body_revision,layout_revision,mark_color,icon,icon_color)
      VALUES(?,?,'note','保留',12,34,?,?,'v-stored','正文',3,9,'#123abc','rocket','rose')`)
    const mapped = [0, 2, 4, 5]
    for (let i = 0; i < 16; i++) insert.run(10 + i * 3, "n" + i, Math.floor(i / 4), i % 4)
    const select = "SELECT rowid,* FROM nodes ORDER BY rowid"
    const expected = old.prepare(select).all().map((row) => ({
      ...row, importance: mapped[Number(row.importance)], urgency: mapped[Number(row.urgency)], card_wash: null, ...addedFields,
    }))
    const schema = "SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name='nodes' ORDER BY name"
    const indexes = old.prepare(schema).all()
    old.close()
    for (let i = 0; i < 2; i++) {
      const db = openDatabase(path)
      assert.deepEqual(db.prepare(select).all().map((row) => ({ ...row })), expected)
      assert.deepEqual(db.prepare(schema).all(), indexes)
      db.close()
    }
  })
  it("v9 升级到 011，保留非连续 rowid、优先级、配色和已有引用", (t) => {
    const dir = temp(), path = join(dir, "version9.sqlite")
    t.after(() => rmSync(dir, { recursive: true }))
    const old = oldDatabase(path, 9)
    old.exec(`INSERT INTO nodes(rowid,id,node_kind,title,body_md,x,y,importance,urgency,card_wash)
        VALUES(11,'a','idea','议题','甲',3,4,1,2,'fade'),(37,'b','proposal','提案','乙',5,6,6,5,'deeper');
      INSERT INTO node_edges(id,source_node_id,target_node_id,relation,is_visual_only)
        VALUES('ref','a','b','reference',1)`)
    const select = "SELECT rowid,* FROM nodes ORDER BY rowid"
    const expected = old.prepare(select).all().map((row) => ({ ...row, ...addedFields }))
    old.close()
    const db = openDatabase(path)
    assert.deepEqual(db.prepare(select).all().map((row) => ({ ...row })), expected)
    assert.equal(db.prepare("SELECT target_node_id FROM node_edges WHERE id='ref'").get()!.target_node_id, "b")
    for (const table of ["canvas_images", "node_images", "board_dividers"])
      assert.deepEqual(db.prepare("SELECT * FROM " + table).all(), [])
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
    db.close()
  })
  it("011 从历史事件识别撤销创建，真实归档重做沿用初次序号，保留 v10 图片引用与挡板", (t) => {
    const dir = temp(), path = join(dir, "archive.sqlite")
    t.after(() => rmSync(dir, { recursive: true }))
    const old = oldDatabase(path, 10)
    const insert = old.prepare(`INSERT INTO nodes(id,node_kind,title,x,y,archived_at,mark_color,card_wash,
        board_column_id,board_position,global_board_column_id,global_board_position)
      VALUES(?,'task',?,0,0,'2026-12-20T09:00:00.000Z','plum','fade','global_inbox',0,'global_inbox',0)`)
    for (const id of ["first", "second", "third", "new", "copy", "derived", "legacy-b", "legacy-a", "latest"]) {
      insert.run(id, id)
      old.prepare(`INSERT INTO task_work_streams(id,task_node_id,kind,title,position,required,stage)
        VALUES(?,?,'main','主线',0,1,'clarify')`).run("stream-" + id, id)
    }
    old.exec(`
      UPDATE nodes SET archived_at='2026-12-21T09:00:00.000Z' WHERE id='latest';
      INSERT INTO nodes(id,node_kind,title,x,y) VALUES('req','requirement','带图需求',1,2);
      INSERT INTO canvas_images(id,media_id,x,y) VALUES('image','media',3,4);
      INSERT INTO node_images(id,node_id,image_id,position) VALUES('link','req','image',0);
      INSERT INTO board_dividers(id,column_id,after_task_id) VALUES('divider','global_inbox','first');
      INSERT INTO activity_events(id,node_id,actor_kind,actor_id,source,type,payload_json) VALUES
        ('a','first','human','test','http','node.archived','{}'),
        ('b','first','human','test','http','node.restored','{"summary":"撤销归档节点"}'),
        ('c','second','human','test','http','node.archived','{}'),
        ('d','first','human','test','http','node.archived','{"summary":"重做归档节点"}'),
        ('e','third','human','test','http','node.archived','{"summary":"撤销新建 Task"}'),
        ('f','third','human','test','http','node.restored','{"summary":"重做新建 Task"}'),
        ('g','third','human','test','http','node.archived','{}'),
        ('h','third','human','test','http','node.restored','{"summary":"撤销删除画布所选内容"}'),
        ('i','third','human','test','http','node.archived','{"summary":"重做删除画布所选内容"}'),
        ('j','new','human','test','http','node.archived','{"summary":"撤销新建 Task"}'),
        ('k','copy','human','test','http','node.archived','{"summary":"撤销复制节点"}'),
        ('l','derived','human','test','http','node.archived','{"summary":"撤销派生 Task"}');
    `)
    const before = snapshot(old)
    old.close()
    for (let i = 0; i < 2; i++) {
      const db = openDatabase(path)
      const after = snapshot(db)
      for (const table of ["canvas_images", "node_images", "board_dividers", "activity_events", "task_work_streams"])
        assert.deepEqual(after[table], before[table])
      assert.equal(after.nodes.length, before.nodes.length)
      const data = board(db, { track: "global", filter: "all" })
      assert.deepEqual(data.archivedTasks.map((task) => task.id), ["latest", "third", "second", "first", "legacy-a", "legacy-b"])
      for (const task of data.archivedTasks)
        assert.deepEqual([task.cardColor, task.cardWash, task.borderWidth, task.borderColor], ["plum", "fade", 0, null])
      assert.equal(data.columns.find((column) => column.id === "global_inbox")!.archivedCount, 6)
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
      db.close()
    }
  })
  for (const version of [9, 10]) it(`011 回填失败时完整回滚至 v${version}，修复后可重试`, (t) => {
    const dir = temp(), path = join(dir, "retry.sqlite")
    t.after(() => rmSync(dir, { recursive: true }))
    const old = oldDatabase(path, version)
    old.exec(`INSERT INTO nodes(id,node_kind,title,x,y,archived_at) VALUES('n','idea','归档',0,0,'2026-12-20');
      CREATE TRIGGER fail_backfill BEFORE UPDATE ON nodes BEGIN SELECT RAISE(ABORT,'回填失败'); END;`)
    const original = snapshot(old)
    const schema = old.prepare("SELECT * FROM sqlite_schema").all()
    old.close()
    assert.throws(() => openDatabase(path), /回填失败/)
    const failed = new DatabaseSync(path)
    assert.equal(failed.prepare("PRAGMA user_version").get()!.user_version, version)
    assert.deepEqual(failed.prepare("SELECT * FROM sqlite_schema").all(), schema)
    assert.deepEqual(snapshot(failed), original)
    failed.exec("DROP TRIGGER fail_backfill")
    failed.close()
    const db = openDatabase(path)
    assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, 11)
    assert.deepEqual(Object.values(db.prepare("SELECT title,archived_at,archive_source FROM nodes").get()!),
      ["归档", "2026-12-20", "archive"])
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
    db.close()
  })
  it("010 建表中途失败会撤销整次升级并保留 v9 原库", (t) => {
    const dir = temp(), path = join(dir, "rollback.sqlite")
    t.after(() => rmSync(dir, { recursive: true }))
    const old = oldDatabase(path, 9)
    old.exec("CREATE TABLE board_dividers(id TEXT PRIMARY KEY)")
    const original = snapshot(old)
    old.close()
    assert.throws(() => openDatabase(path), /board_dividers already exists/)
    const after = new DatabaseSync(path)
    assert.equal(after.prepare("PRAGMA user_version").get()!.user_version, 9)
    assert.deepEqual(snapshot(after), original)
    after.close()
  })
  for (const [fault, inject, error] of [
    ["损坏的旧坐标", "PRAGMA ignore_check_constraints=ON; UPDATE nodes SET urgency=4", /NOT NULL/],
    ["缺失的泳道触发器", "DROP TRIGGER validate_bindings_1", /泳道触发器/],
    ["失效的项目外键", "PRAGMA foreign_keys=OFF; UPDATE nodes SET project_id='missing'", /外键检查/],
  ] as const) it(`009 遇到${fault}会回滚并在关闭连接前恢复外键`, (t) => {
    const dir = temp(), path = join(dir, "rollback.sqlite")
    t.after(() => rmSync(dir, { recursive: true }))
    const old = oldDatabase(path, 8)
    old.exec("INSERT INTO nodes(id,node_kind,title,x,y,importance) VALUES('old','idea','旧节点',1,2,3)")
    old.exec(inject)
    const before = snapshot(old)
    old.close()
    const close = DatabaseSync.prototype.close
    let foreignKeys
    const observer = t.mock.method(DatabaseSync.prototype, "close", function (this: DatabaseSync) {
      foreignKeys = this.prepare("PRAGMA foreign_keys").get()!.foreign_keys
      close.call(this)
    })
    assert.throws(() => openDatabase(path), error)
    observer.mock.restore()
    assert.equal(foreignKeys, 1)
    const after = new DatabaseSync(path)
    assert.equal(after.prepare("PRAGMA user_version").get()!.user_version, 8)
    assert.equal(after.prepare("SELECT 1 FROM sqlite_schema WHERE name='nodes_new'").get(), undefined)
    assert.deepEqual(snapshot(after), before)
    after.close()
  })
  it("007 最后一列冲突时连同 004 至 006 及项目字段整体回滚", (t) => {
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
    after.exec("PRAGMA user_version=12")
    after.close()
    assert.throws(() => openDatabase(path), /不支持此数据库版本/)
  })
})
