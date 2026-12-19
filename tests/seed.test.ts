import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { applySeed, initializeSeed, preview } from "../apps/server/src/db/seed"
import { openDatabase, withTransaction, type DB } from "../apps/server/src/db"
import { Canvas, MdDraft, splitDraft } from "../packages/shared/src"
import { setup, snapshot, temp } from "./support"
import { recordReminder, scanCryo, suggestMerge } from "../apps/server/src/domain/cryo"
import { context } from "../apps/server/src/domain/model"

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
  it("示例项目创建和重新载入时保留各自的图标和分类色", async (t) => {
    const { req } = setup(t, true)
    for (const reload of [false, true]) {
      if (reload) await req("POST", "/seed/reload")
      const [first, second] = await req("GET", "/projects")
      assert.deepEqual([first.icon, first.color, second.icon, second.color], ["✍️", "blue", "🔎", "teal"])
    }
  })
  for (const sampleFirst of [false, true]) {
    it(`人工提交的合并建议保留全部引用，示例排在第${sampleFirst ? 1 : 2}位`, async (t) => {
      const { db, req, make } = setup(t, true)
      const real = await make("idea", "一条真实的工作记录", "seed_project_1")
      const sample = "seed_node_1"
      const nodeIds = sampleFirst ? [sample, real.id] : [real.id, sample]
      const agent = context(db, { actorKind: "agent", actorId: "test", source: "remy-agent" })
      const suggestion = withTransaction(db, () =>
        suggestMerge(agent, { nodeIds, summary: "一起整理" }),
      )
      for (const operation of ["clear", "reload"]) {
        await req("POST", "/seed/" + operation)
        assert.deepEqual((await req("GET", "/cryo")).suggestions, [suggestion])
        assert.equal((await req("GET", "/nodes/" + sample)).node.status, "open")
        assert.equal((await req("GET", "/nodes/" + real.id)).node.status, "open")
      }
    })
  }

  it("冷冻巡检不阻止清空示例，示例重载后也不会继承旧提醒", async (t) => {
    const { db, req } = setup(t, true)
    const original = preview(db)
    db.exec("UPDATE nodes SET last_progress_at = '2020-01-01T00:00:00.000Z'")
    assert.ok(scanCryo(db).reminders > 0)
    assert.deepEqual(preview(db), original)
    await req("POST", "/seed/clear")
    assert.equal(db.prepare("SELECT count(*) n FROM nodes").get()!.n, 0)
    assert.equal(db.prepare("SELECT count(*) n FROM activity_events").get()!.n, 0)
    assert.deepEqual(await req("GET", "/projects"), [])
    await req("POST", "/seed/reload")
    assert.equal((await req("GET", "/cryo")).nodes.some((n: { reminder: string }) => n.reminder), false)
  })

  it("清空示例只移除相关自动建议，保留真实提醒与用户主动引用的示例", async (t) => {
    const { db, req, make } = setup(t, true)
    const real = await make("proposal", "从读者评论里找选题", "seed_project_1")
    db.exec("UPDATE nodes SET last_progress_at='2020-01-01T00:00:00.000Z'")
    scanCryo(db)
    assert.ok((await req("GET", "/cryo")).suggestions.length)
    const agent = context(db, { actorKind: "agent", actorId: "test", source: "remy-agent" })
    recordReminder(agent, { nodeId: "seed_node_2", summary: "请保留此提案" })
    await req("POST", "/seed/clear")
    const cryo = await req("GET", "/cryo")
    const reminder = (id: string) => cryo.nodes.find((n: { id: string }) => n.id === id)?.reminder
    assert.ok(reminder(real.id))
    assert.equal(reminder("seed_node_2"), "请保留此提案")
    assert.equal(db.prepare("SELECT count(*) n FROM activity_events WHERE type='cryo.merge_suggested'").get()!.n, 0)
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
  })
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
    assert.deepEqual([proposals.x, proposals.y, proposals.width, proposals.height], [24, 40, 692, 470])
    assert.deepEqual([execution.x, execution.y, execution.width, execution.height, execution.styleVariant], [772, 40, 720, 532, "ghost"])
    const positions = (selected: typeof nodes) => selected
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .map(({ nodeKind, x, y }) => [nodeKind, x, y])
    assert.deepEqual(positions(nodes.filter((n) => n.canvasFrameId === proposals.id)), [
      ["proposal", 48, 120], ["proposal", 384, 120],
      ["proposal", 48, 330], ["proposal", 384, 330],
    ])
    assert.deepEqual(positions(nodes.filter((n) => n.canvasFrameId === execution.id)), [
      ["requirement", 804, 225], ["task", 1152, 225], ["task", 1152, 395],
    ])
    const draft = MdDraft.parse(await req("GET", "/drafts/seed_draft_1"))
    assert.equal(draft.title, "下周选题脑暴 · 读者痛点")
    assert.equal(draft.projectId, ugc.id)
    assert.match(draft.bodyMd, /^# 下周选题脑暴\n/)
    assert.equal(splitDraft(draft.bodyMd, "headings").length, 3)
    assert.equal(splitDraft(draft.bodyMd, "checklist").length, 2)
  })
  for (const customized of [false, true]) {
    it(`已初始化的旧示例库升级布局，${customized ? "保留手调过的卡片和框" : "默认坐标与全新示例一致"}，重启幂等`, (t) => {
      const { db } = setup(t, true)
      const cards = () => db.prepare("SELECT id,x,y,layout_revision FROM nodes ORDER BY rowid").all()
      const frames = () => db.prepare("SELECT id,x,y,width,height,layout_revision FROM canvas_frames ORDER BY rowid").all()
      const expectedCards = cards()
      const expectedFrames = frames()
      const legacyX = [64, 340, 64, 340, 700, 1010, 1010, 100, 420, 120, 445]
      for (const [i, x] of legacyX.entries()) {
        db.prepare("UPDATE nodes SET x=? WHERE id=?").run(x, expectedCards[i].id)
        if (x !== expectedCards[i].x) expectedCards[i].layout_revision = 2
      }
      db.exec(`UPDATE canvas_frames SET width=580 WHERE id='seed_frame_1';
        UPDATE canvas_frames SET x=660,width=640 WHERE id='seed_frame_2'`)
      for (const frame of expectedFrames) frame.layout_revision = 2
      if (customized) {
        db.exec(`UPDATE nodes SET y=135 WHERE id='seed_node_1';
          UPDATE nodes SET layout_revision=3 WHERE id='seed_node_2';
          UPDATE canvas_frames SET height=480 WHERE id='seed_frame_1';
          UPDATE canvas_frames SET layout_revision=4 WHERE id='seed_frame_2'`)
        expectedCards.splice(0, 2, ...cards().slice(0, 2))
        expectedFrames.splice(0, 2, ...frames())
      }
      for (let restart = 0; restart < 2; restart++) {
        initializeSeed(db)
        assert.deepEqual(cards(), expectedCards)
        assert.deepEqual(frames(), expectedFrames)
      }
    })
  }
  it("旧示例升级目标位置已被手调卡占用时跳过移动，避免引入重叠", (t) => {
    const { db, req } = setup(t, true)
    db.prepare("UPDATE nodes SET x=420, layout_revision=1 WHERE id='seed_node_9'").run()
    return req("POST", "/nodes", {
      nodeKind: "note",
      projectId: "seed_project_2",
      title: "同行手调卡",
      x: 750,
      y: 190,
    }, 201).then(() => {
      initializeSeed(db)
      const row = db.prepare("SELECT x, layout_revision FROM nodes WHERE id='seed_node_9'").get() as { x: number; layout_revision: number }
      assert.deepEqual({ ...row }, { x: 420, layout_revision: 1 })
    })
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
  it("两端都可重建时，重载会恢复完整示例关系和合并状态", async (t) => {
    const { req } = setup(t, true)
    const space = "seed_project_1"
    const canvas = async () => Canvas.parse(await req("GET", "/canvas?space=" + space))
    const edgeIds = (await canvas()).edges.map((edge) => edge.id).sort()
    await req("POST", "/canvas/delete", { space, nodeIds: [], edgeIds })
    assert.equal((await canvas()).edges.length, 0)
    await req("POST", "/seed/reload")
    assert.deepEqual((await canvas()).edges.map((edge) => edge.id).sort(), edgeIds)
    const { sources } = await req("GET", "/nodes/seed_node_5")
    assert.deepEqual(sources.map((n: { status: string }) => n.status), ["merged", "merged"])
  })

  for (const action of ["来源转 Task", "来源重新合并", "需求转 Task"] as const) {
    it(`${action}，重载和清空再重载不补回与保留卡冲突的示例关系`, async (t) => {
      const { db, req, make } = setup(t, true)
      const count = fixtureCounter(db)
      const space = "seed_project_1"
      const id = action === "需求转 Task" ? "seed_node_5" : "seed_node_3"
      const path = "/nodes/" + id
      const read = async () => (await req("GET", path)).node
      const canvas = async () => Canvas.parse(await req("GET", "/canvas?space=" + space))
      const edges = (await canvas()).edges.filter((e) => e.sourceNodeId === id || e.targetNodeId === id)
      assert.equal(edges.length, action === "需求转 Task" ? 4 : 1)
      await req("POST", "/canvas/delete", { space, nodeIds: [], edgeIds: edges.map((e) => e.id) })
      let destination: string | undefined
      if (action === "来源重新合并") {
        const other = await make("proposal", "另一个提案", space)
        const merged = await req("POST", "/evolution/merge", { sourceIds: [id, other.id], title: "新需求" }, 201)
        destination = merged.id
      } else {
        const convert = async (toKind: string) => {
          const n = await read()
          await req("POST", path + "/convert", { space, fromKind: n.nodeKind, toKind, expectedBodyRevision: n.bodyRevision })
        }
        if (action === "来源转 Task") await convert("requirement")
        await convert("task")
      }
      const saved = await read()
      for (const op of ["reload", "clear", "reload", "reload"]) {
        const expected = (await req("GET", "/seed/preview"))[op]
        assert.equal(count(db), expected.removed + expected.retained)
        assert.deepEqual(await req("POST", "/seed/" + op), expected)
        assert.equal(count(db), expected.retained + expected.loaded)
        const current = await read()
        assert.deepEqual([current.nodeKind, current.status, current.streamId], [saved.nodeKind, saved.status, saved.streamId])
        const linked = (await canvas()).edges.filter((e) => e.sourceNodeId === id || e.targetNodeId === id)
        assert.deepEqual(linked.map((e) => e.targetNodeId), destination ? [destination] : [])
        assert.deepEqual(db.prepare(`SELECT id FROM nodes WHERE status='merged' AND NOT EXISTS (
          SELECT 1 FROM node_edges WHERE relation='merge' AND source_node_id=nodes.id)`).all(), [])
        assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
      }
      if (action === "来源转 Task") {
        const original = await req("GET", "/nodes/seed_node_5")
        assert.equal(original.children.length, 2)
        for (let child of original.children) {
          while (child.stage !== "human_accept") {
            child = await req("POST", "/streams/" + child.streamId + "/stage", {
              action: "advance", expectedStageRevision: child.stageRevision,
            })
          }
          await req("POST", "/streams/" + child.streamId + "/stage", { action: "accept", expectedStageRevision: child.stageRevision })
        }
        const result = await req("POST", "/requirements/seed_node_5/complete")
        assert.deepEqual(result.completedSourceIds, ["seed_node_4"])
        assert.equal((await read()).status, "open")
      }
    })
  }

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
