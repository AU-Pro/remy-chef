import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { applySeed, initializeSeed, preview } from "../apps/server/src/db/seed"
import { openDatabase, withTransaction, type DB } from "../apps/server/src/db"
import { Canvas, MdDraft, splitDraft } from "../packages/shared/src"
import { setup, snapshot, temp } from "./support"

// Capture exact fixture identities from the pristine test database, before adding user data.
function fixtureCounter(db: DB) {
  const fixture = Object.entries(snapshot(db)).map(([table, rows]) => ({
    table,
    ids: new Set(
      rows.map((r) => r.id).filter((id) => String(id).startsWith("seed_")),
    ),
  }))
  return (current: DB) =>
    fixture.reduce((count, { table, ids }) => {
      const rows = current.prepare("SELECT * FROM " + table).all()
      return count + rows.filter((row) => ids.has(row.id)).length
    }, 0)
}

describe("7 · 示例预览、清空、重载与故障恢复", () => {
  it("示例框互不重叠，成员位置正确，示例草稿可按标题或清单拆分", async (t) => {
    const { req } = setup(t, true)
    const [ugc, koc] = await req("GET", "/projects")
    for (const { id } of [ugc, koc]) {
      const { frames } = Canvas.parse(await req("GET", "/canvas?space=" + id))
      for (const [i, a] of frames.entries())
        for (const b of frames.slice(i + 1))
          assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y)
    }
    const { frames, nodes } = Canvas.parse(await req("GET", "/canvas?space=" + ugc.id))
    const proposals = frames.find((f) => f.title === "选题与提案")!
    const execution = frames.find((f) => f.title === "本周执行")!
    assert.deepEqual([proposals.x, proposals.y, proposals.width, proposals.height], [24, 40, 580, 470])
    assert.deepEqual([execution.x, execution.y, execution.width, execution.height, execution.styleVariant], [660, 40, 640, 532, "ghost"])
    const positions = (selected: typeof nodes) => selected
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .map(({ nodeKind, x, y }) => [nodeKind, x, y])
    assert.deepEqual(positions(nodes.filter((n) => n.nodeKind === "proposal")), [
      ["proposal", 64, 120], ["proposal", 340, 120],
      ["proposal", 64, 330], ["proposal", 340, 330],
    ])
    assert.deepEqual(positions(nodes.filter((n) => n.canvasFrameId === execution.id)), [
      ["requirement", 700, 225], ["task", 1010, 225], ["task", 1010, 395],
    ])
    const draft = MdDraft.parse(await req("GET", "/drafts/seed_draft_1"))
    assert.equal(draft.title, "下周选题脑暴 · 读者痛点")
    assert.equal(draft.projectId, ugc.id)
    assert.match(draft.bodyMd, /^# 下周选题脑暴\n/)
    assert.equal(splitDraft(draft.bodyMd, "headings").length, 3)
    assert.equal(splitDraft(draft.bodyMd, "checklist").length, 2)
  })
  for (const samplePatch of [
    { bodyMd: "用户编辑过的正文", expectedRevision: 1 },
    { status: "archived" },
  ])
    it(`清空和重载保留用户草稿及${samplePatch.status ? "归档" : "编辑"}的示例草稿`, async (t) => {
      const { req } = setup(t, true)
      const [, koc] = await req("GET", "/projects")
      const user = await req("POST", "/drafts", { title: "用户草稿", projectId: koc.id }, 201)
      const unassigned = await req("POST", "/drafts", { title: "未分配草稿" }, 201)
      const sample = await req("PATCH", "/drafts/seed_draft_1", samplePatch)
      for (const op of ["clear", "reload"]) {
        await req("POST", "/seed/" + op)
        for (const draft of [user, unassigned, sample])
          assert.deepEqual(await req("GET", "/drafts/" + draft.id), draft)
        assert.ok((await req("GET", "/projects")).some((p: { id: string }) => p.id === koc.id))
      }
    })
  it("纯示例首次载入、清空后重启、默认列与偏好独立", (t) => {
    const dir = temp()
    t.after(() => rmSync(dir, { recursive: true }))
    const path = join(dir, "seed.sqlite")
    let db = openDatabase(path)
    initializeSeed(db)
    const count = fixtureCounter(db)
    const total = count(db)
    const expected = preview(db)
    assert.equal(expected.clear.removed, total)
    assert.ok(expected.clear.removed > 0)
    assert.equal(expected.clear.retained, 0)
    assert.deepEqual(
      withTransaction(db, () => applySeed(db, "clear")),
      expected.clear,
    )
    assert.equal(count(db), 0)
    db.close()
    db = openDatabase(path)
    initializeSeed(db)
    assert.equal(db.prepare("SELECT count(*) n FROM nodes").get()!.n, 0)
    assert.equal(db.prepare("SELECT count(*) n FROM board_columns").get()!.n, 5)
    assert.equal(
      db
        .prepare("SELECT value_json FROM app_settings WHERE key='seeded'")
        .get()!.value_json,
      "true",
    )
    const next = preview(db)
    assert.equal(next.reload.removed, 0)
    assert.equal(next.reload.loaded, expected.clear.removed)
    assert.deepEqual(
      withTransaction(db, () => applySeed(db, "reload")),
      next.reload,
    )
    assert.equal(count(db), total)
    assert.equal(next.reload.loaded, count(db))
    assert.deepEqual(preview(db), expected)
    db.close()
  })
  it("混合库按固定清单保护用户、项目、框、Task 主线及历史，连续重载", async (t) => {
    const { db, req, make } = setup(t, true),
      p = (await req("GET", "/projects"))[0],
      canvas = await req("GET", "/canvas?space=" + p.id),
      f = canvas.frames[0],
      task = canvas.nodes.find((n: any) => n.nodeKind === "task")
    const count = fixtureCounter(db)
    const mine = await make("note", "用户自己的内容", p.id)
    await req("PATCH", "/canvas/layout", {
      space: p.id,
      frames: [],
      nodes: [
        { id: mine.id, x: 55, y: 77, frameId: f.id, expectedLayoutRevision: 1 },
      ],
    })
    await req(
      "POST",
      "/edges",
      { sourceNodeId: mine.id, targetNodeId: task.id },
      201,
    )
    const userId = "seed_looks_like_a_fixture"
    db.prepare(
      "INSERT INTO nodes(id,node_kind,title,x,y) VALUES(?,'note','保留自定义 ID',0,0)",
    ).run(userId)
    await req("PATCH", "/settings", { theme: "dark" })
    const history = (await req("GET", "/tasks/" + task.id + "/process")).history
    for (const op of ["clear", "reload", "reload"]) {
      const before = count(db)
      const expected = (await req("GET", "/seed/preview"))[op]
      assert.ok(expected.retained > 0)
      assert.deepEqual(await req("POST", "/seed/" + op, {}), expected)
      assert.equal(before, expected.removed + expected.retained)
      assert.equal(count(db), expected.retained + expected.loaded)
      assert.equal(
        (await req("GET", "/nodes/" + mine.id)).node.canvasFrameId,
        f.id,
      )
      assert.ok(db.prepare("SELECT id FROM nodes WHERE id=?").get(userId))
      assert.deepEqual(
        (await req("GET", "/tasks/" + task.id + "/process")).history,
        history,
      )
      assert.equal((await req("GET", "/settings")).theme, "dark")
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
    }
  })
  it("恢复示例适配已删除的默认列及项目自定义模板", async (t) => {
    const { db, req } = setup(t, true)
    const p = (await req("GET", "/projects"))[0]
    await req("PUT", "/projects/" + p.id + "/board-mode", { mode: "custom" })
    await req("DELETE", "/board/columns/global_inbox", {
      replacementColumnId: "global_plan",
    })
    for (const op of ["clear", "reload"]) {
      const before = await req("GET", "/seed/preview")
      assert.deepEqual(await req("POST", "/seed/" + op, {}), before[op])
    }
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
    assert.deepEqual(
      db
        .prepare(
          "SELECT n.id FROM nodes n JOIN projects p ON p.id=n.project_id JOIN board_columns c ON c.id=n.board_column_id WHERE p.board_mode='custom' AND c.project_id IS NOT n.project_id",
        )
        .all(),
      [],
    )
  })
  it("清空后用户完结的需求不会因重载而重新挂上未完成的示例子项", async (t) => {
    const { db, req } = setup(t, true)
    const requirement = db
      .prepare("SELECT id FROM nodes WHERE node_kind='requirement'")
      .get()!.id
    const task = await req(
      "POST",
      "/requirements/" + requirement + "/tasks",
      { title: "保留用户任务" },
      201,
    )
    await req("POST", "/seed/clear", {})
    assert.deepEqual(
      (await req("GET", "/nodes/" + requirement)).children.map(
        (n: any) => n.id,
      ),
      [task.id],
    )
    for (let i = 1; i <= 7; i++)
      await req("POST", "/streams/" + task.streamId + "/stage", {
        action: i === 7 ? "accept" : "advance",
        expectedStageRevision: i,
      })
    await req("POST", "/requirements/" + requirement + "/complete", {})
    const { reload } = await req("GET", "/seed/preview")
    assert.deepEqual(await req("POST", "/seed/reload", {}), reload)
    const detail = await req("GET", "/nodes/" + requirement)
    assert.equal(detail.node.status, "completed")
    assert.deepEqual(
      detail.children.map((c: any) => c.status),
      ["completed"],
    )
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
  })
  it("冻结需求重载保留现有子 Task 及其主线，清空后不补挂", async (t) => {
    const { db, req } = setup(t, true)
    const id = db
      .prepare("SELECT id FROM nodes WHERE node_kind='requirement'")
      .get()!.id
    const read = () => req("GET", "/nodes/" + id)
    const before = (await read()).children
    assert.equal(before.length, 2)
    const histories = () =>
      Promise.all(
        before.map(
          async (n: { id: string }) =>
            (await req("GET", "/tasks/" + n.id + "/process")).history,
        ),
      )
    const history = await histories()
    await req("POST", "/evolution/freeze", { nodeIds: [id] })
    await req("POST", "/seed/reload", {})
    assert.equal((await read()).node.status, "snoozed")
    assert.deepEqual((await read()).children, before)
    assert.deepEqual(await histories(), history)
    await req("POST", "/seed/clear", {})
    await req("POST", "/seed/reload", {})
    assert.deepEqual((await read()).children, [])
  })
  it("归档需求的现有活动子项保留，清空后重载不再附加子项", async (t) => {
    const { db, req } = setup(t, true)
    const id = db
      .prepare("SELECT id FROM nodes WHERE node_kind='requirement'")
      .get()!.id
    const children = () =>
      db
        .prepare(
          "SELECT target_node_id FROM node_edges WHERE source_node_id=? AND relation='derive' ORDER BY id",
        )
        .all(id)
    const before = children()
    assert.equal(before.length, 2)
    await req("DELETE", "/nodes/" + id)
    await req("POST", "/seed/reload", {})
    assert.deepEqual(children(), before)
    await req("POST", "/seed/clear", {})
    await req("POST", "/seed/reload", {})
    assert.ok(
      db.prepare("SELECT archived_at FROM nodes WHERE id=?").get(id)
        ?.archived_at,
    )
    assert.deepEqual(children(), [])
    for (const { target_node_id } of before)
      assert.equal(
        db.prepare("SELECT id FROM nodes WHERE id=?").get(target_node_id),
        undefined,
      )
  })
  for (const op of ["clear", "reload"] as const)
    it(op + " 中途失败经 HTTP 事务恢复逐表原状", async (t) => {
      const { db, req } = setup(t, true),
        before = snapshot(db)
      if (op === "clear")
        db.exec(
          "CREATE TRIGGER seed_fault BEFORE DELETE ON nodes BEGIN SELECT RAISE(ABORT,'clear failure'); END",
        )
      else
        db.exec(
          "CREATE TRIGGER seed_fault BEFORE INSERT ON stage_history BEGIN SELECT RAISE(ABORT,'reload failure'); END",
        )
      const log = t.mock.method(console, "error", () => {})
      const result = await req("POST", "/seed/" + op, {}, 500)
      assert.equal(result.error.code, "internal_error")
      assert.match(String(log.mock.calls[0].arguments[0]), /failure/)
      assert.deepEqual(snapshot(db), before)
    })
})
