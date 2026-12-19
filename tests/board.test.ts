import { describe, it } from "node:test"
import assert from "node:assert/strict"
import type { BoardMove, WorkNode } from "../packages/shared/src"
import { move } from "../apps/server/src/domain/board"
import { context } from "../apps/server/src/domain/model"
import { setup, snapshot } from "./support"

function drag(task: WorkNode, toColumnId: string): BoardMove {
  return {
    view: { track: "global", filter: "all" },
    taskId: task.id,
    fromColumnId: task.globalBoardColumnId!,
    toColumnId,
    expectedStageRevision: task.stageRevision!,
  }
}

describe("人工拖动推进主线", () => {
  it("方案中可直接拖到执行中和待验收，每次只记录一次真实的阶段变化", async (t) => {
    const { db, req, make } = setup(t)
    const task = await make("task", "本地任务")
    const plan = await req("POST", "/board/moves", drag(task, "global_plan"))
    const build = drag(plan, "global_build")
    await req("POST", "/evolution/freeze", { nodeIds: [task.id] })
    const frozen = snapshot(db)
    await req("POST", "/board/moves", build, 409)
    assert.deepEqual(snapshot(db), frozen)
    await req("POST", "/evolution/unfreeze", { nodeIds: [task.id] })

    const coding = await req("POST", "/board/moves", build)
    assert.deepEqual([coding.stage, coding.stageRevision, coding.globalBoardColumnId], ["coding", 3, "global_build"])
    const before = snapshot(db)
    const stale = await req("POST", "/board/moves", build, 409)
    assert.equal(stale.error.code, "revision_conflict")
    await req("POST", "/board/moves", drag(coding, "global_plan"), 409)
    await req("POST", "/board/moves", drag(coding, "global_done"), 409)
    await req("POST", "/board/moves", { ...drag(coding, "global_done"), action: "accept" }, 409)
    assert.deepEqual(snapshot(db), before)

    const accept = await req("POST", "/board/moves", drag(coding, "global_accept"))
    assert.deepEqual([accept.stage, accept.status, accept.stageRevision, accept.roundNo], ["human_accept", "open", 4, 1])
    const history = db.prepare(`
      SELECT h.stage_revision,h.from_stage,h.to_stage,a.actor_kind,a.thread_link_id
      FROM stage_history h JOIN activity_events a ON a.id=h.activity_event_id
      WHERE h.stream_id=? ORDER BY h.stage_revision
    `).all(task.streamId)
    assert.deepEqual(history.map((row) => Object.values(row)), [
      [1, null, "clarify", "human", null],
      [2, "clarify", "plan", "human", null],
      [3, "plan", "coding", "human", null],
      [4, "coding", "human_accept", "human", null],
    ])
    await req("POST", "/board/moves", drag(accept, "global_done"), 409)
    const done = await req("POST", "/board/moves", { ...drag(accept, "global_done"), action: "accept" })
    assert.equal(done.status, "completed")
    await req("POST", "/board/moves", drag(done, "global_accept"), 409)
  })

  it("身份与拖动来源由服务端决定，详情和非人工调用不能跨步骤", async (t) => {
    const { db, req, make } = setup(t)
    const task = await make("task", "逐步推进")
    const build = drag(task, "global_build")
    const before = snapshot(db)
    for (const actorKind of ["agent", "bridge"] as const) {
      const caller = context(db, { actorKind, actorId: "local", source: "http" })
      assert.throws(() => move(caller, build), { status: 409 })
    }
    for (const extra of [{ actorKind: "human" }, { toStage: "coding" }, { streamId: task.streamId }])
      await req("POST", "/board/moves", { ...build, ...extra }, 422)
    const path = "/streams/" + task.streamId + "/stage"
    const command = { action: "advance", toStage: "coding", expectedStageRevision: 1 }
    await req("POST", path, { ...command, source: "board" }, 422)
    await req("POST", path, command, 409)
    assert.deepEqual(snapshot(db), before)
  })

  it("派发排队、待回报和已解绑的主线都不能跨步骤，原有相邻推进仍可用", async (t) => {
    const { db, req, make } = setup(t)
    const task = await make("task", "已派发")
    db.prepare(`INSERT INTO t3_thread_links(id,stream_id,dispatch_code,is_stage_writer,sync_state)
      VALUES('main',?,'queue',1,'dispatching')`).run(task.streamId)
    const checkBlocked = async () => {
      const before = snapshot(db)
      await req("POST", "/board/moves", drag(task, "global_build"), 409)
      assert.deepEqual(snapshot(db), before)
    }
    await checkBlocked()
    db.exec("UPDATE t3_thread_links SET sync_state='stage_pending', t3_thread_id='thread' WHERE id='main'")
    await checkBlocked()
    db.exec("UPDATE t3_thread_links SET detached_at='2026-12-15', is_stage_writer=0 WHERE id='main'")
    await checkBlocked()
    const plan = await req("POST", "/board/moves", drag(task, "global_plan"))
    assert.equal(plan.stage, "plan")
  })

  it("批次派发不等于主线派发，必需批次阻塞验收和看板移列时整笔回滚", async (t) => {
    const { db, req, make } = setup(t)
    const task = await make("task", "有批次的任务")
    const batches = "/tasks/" + task.id + "/batches"
    const optional = await req("POST", batches, { title: "可选", required: false }, 201)
    db.prepare(`INSERT INTO t3_thread_links(id,stream_id,dispatch_code,is_stage_writer,sync_state)
      VALUES('batch',?,'other',1,'stage_pending')`).run(optional.streams[1].id)
    const coding = await req("POST", "/board/moves", drag(task, "global_build"))
    assert.equal(coding.stage, "coding")
    assert.equal(db.prepare("SELECT awaiting_report FROM t3_thread_links").get()!.awaiting_report, 1)
    await req("POST", batches, { title: "必需" }, 201)
    const projected = (await req("GET", "/nodes/" + task.id)).node
    assert.equal(projected.stage, "clarify")
    const testing = await req("POST", "/board/columns", {
      scope: "global", name: "测试", boundStages: ["testing"],
    }, 201)
    const before = snapshot(db)
    for (const [column, message] of [
      ["global_plan", /当前阶段/],
      [testing.id, /仍有必需批次/],
      ["global_accept", /请先交付必需批次/],
    ] as const) {
      const result = await req("POST", "/board/moves", drag(projected, column), 409)
      assert.match(result.error.message, message)
    }
    assert.deepEqual(snapshot(db), before)
  })
})

describe("6 · 双轨投影、筛选排序、模板往返与删列", () => {
  it("详情、画布、主板、迷你板和 Task 流程共享卡片颜色", async (t) => {
    const { req, make } = setup(t)
    const parent = await make("requirement", "小组")
    const child = await req("POST", "/requirements/" + parent.id + "/tasks", { title: "任务" }, 201)
    await req("PATCH", "/nodes/" + child.id, { cardColor: "warning" })
    const board = "/board?track=global&filter=all"
    for (const n of [
      (await req("GET", "/nodes/" + child.id)).node,
      (await req("GET", "/canvas?space=none")).nodes.find((n: any) => n.id === child.id),
      (await req("GET", board)).tasks[0],
      (await req("GET", board + "&requirementId=" + parent.id)).tasks[0],
      (await req("GET", "/tasks/" + child.id + "/process")).node,
    ]) assert.equal(n.cardColor, "warning")
  })
  it("隐藏卡相对顺序、无项目及项目投影、归档压紧双轨", async (t) => {
    const { db, make, req } = setup(t),
      p = await req("POST", "/projects", { name: "本机" }, 201)
    const origin = "global_inbox",
      manual = (
        await req(
          "POST",
          "/board/columns",
          { name: "手动", scope: "global" },
          201,
        )
      ).id
    const view = { track: "global", filter: "all" }
    const move = (
      n: any,
      from: string,
      to: string,
      v: any = view,
      anchors = {},
      status = 200,
    ) =>
      req(
        "POST",
        "/board/moves",
        {
          view: v,
          taskId: n.id,
          fromColumnId: from,
          toColumnId: to,
          expectedStageRevision: 1,
          ...anchors,
        },
        status,
      )
    const a = await make("task", "甲", p.id),
      h = await make("task", "隐藏"),
      b = await make("task", "乙", p.id),
      h2 = await make("task", "隐藏乙"),
      c = await make("task", "丙", p.id)
    const v = { track: "project", filter: p.id }
    await move(c, origin, origin, v, { beforeTaskId: b.id, afterTaskId: a.id })
    const order = async (track: string, filter: string) =>
      (
        await req("GET", "/board?track=" + track + "&filter=" + filter)
      ).tasks.map((n: any) => n.id)
    assert.deepEqual(await order("global", "all"), [
      a.id,
      h.id,
      c.id,
      b.id,
      h2.id,
    ])
    assert.deepEqual(await order("project", p.id), [a.id, c.id, b.id])
    await move(b, origin, origin, v, { beforeTaskId: h.id }, 409)
    for (const [n, v] of [
      [h, { track: "global", filter: "none" }],
      [a, { track: "project", filter: p.id }],
    ] as const) {
      const moved = await move(n, origin, manual, v)
      assert.equal(moved.boardColumnId, manual)
      assert.equal(moved.globalBoardColumnId, manual)
    }
    for (const filter of ["all", "none"]) {
      await req("GET", "/board?track=project&filter=" + filter, undefined, 422)
      await move(c, origin, manual, { track: "project", filter }, {}, 422)
    }
    await req(
      "POST",
      "/board/columns",
      { scope: "project", projectId: p.id, name: "非法" },
      409,
    )
    await req("DELETE", "/nodes/" + a.id)
    const ns = db
      .prepare(
        "SELECT * FROM nodes WHERE archived_at IS NULL ORDER BY global_board_position",
      )
      .all()
    for (const n of ns) {
      const global = ns.filter(
        (m) => m.global_board_column_id === n.global_board_column_id,
      )
      assert.equal(global.indexOf(n), n.global_board_position)
      assert.equal(
        global.filter((m) => m.project_id === n.project_id).indexOf(n),
        n.board_position,
      )
    }
  })
  it("筛选列首尾只接受当前边界，隐藏卡不使边界失效", async (t) => {
    const { make, req, db } = setup(t)
    const p = await req("POST", "/projects", { name: "筛选" }, 201)
    const moving = await make("task", "移动", p.id)
    const first = await make("task", "原末卡", p.id)
    const last = await make("task", "新末卡", p.id)
    await make("task", "隐藏卡")
    const move = (anchors: object, status: number) =>
      req(
        "POST",
        "/board/moves",
        {
          view: { track: "global", filter: p.id },
          fromColumnId: "global_inbox",
          toColumnId: "global_inbox",
          taskId: moving.id,
          expectedStageRevision: 1,
          ...anchors,
        },
        status,
      )
    const before = snapshot(db)
    await move({ afterTaskId: first.id }, 409)
    await move({ beforeTaskId: last.id }, 409)
    assert.deepEqual(snapshot(db), before)
    await move({ afterTaskId: last.id }, 200)
    await move({ beforeTaskId: first.id }, 200)
  })
  it("独立项目轨、归档映射、列删除承接、最后一列及外键", async (t) => {
    const { req, make, db } = setup(t),
      p = await req("POST", "/projects", { name: "自定义" }, 201)
    const task = await make("task", "项目卡", p.id),
      old = await make("task", "归档卡", p.id)
    await req("DELETE", "/nodes/" + old.id)
    const mode = (mode: string) =>
      req("PUT", "/projects/" + p.id + "/board-mode", { mode })
    const local = () => req("GET", "/board?track=project&filter=" + p.id)
    const create = (name: string, project: boolean) =>
      req(
        "POST",
        "/board/columns",
        project
          ? { name, scope: "project", projectId: p.id }
          : { name, scope: "global" },
        201,
      )
    await mode("custom")
    const template = await local(),
      start = template.columns[0].id
    assert.notEqual(start, "global_inbox")
    assert.equal(
      db.prepare("SELECT board_column_id FROM nodes WHERE id=?").get(old.id)!
        .board_column_id,
      start,
    )
    const manual = await create("项目手动列", true),
      global = await create("全局手动列", false)
    await req("POST", "/board/moves", {
      view: { track: "project", filter: p.id },
      fromColumnId: start,
      toColumnId: manual.id,
      taskId: task.id,
      expectedStageRevision: 1,
    })
    await req("POST", "/board/moves", {
      view: { track: "global", filter: p.id },
      fromColumnId: "global_inbox",
      toColumnId: global.id,
      taskId: task.id,
      expectedStageRevision: 1,
    })
    assert.equal((await local()).tasks[0].boardColumnId, manual.id)
    await req("DELETE", "/board/columns/" + global.id, {}, 409)
    await req(
      "DELETE",
      "/board/columns/" + global.id,
      { replacementColumnId: manual.id },
      409,
    )
    await req("DELETE", "/board/columns/" + global.id, {
      replacementColumnId: "global_plan",
    })
    let card = (await local()).tasks[0]
    assert.equal(card.globalBoardColumnId, "global_plan")
    assert.equal(card.boardColumnId, manual.id)
    const ordered = (await local()).columns.map((c: any) => c.id).reverse()
    await req(
      "PUT",
      "/board/columns/order",
      { scope: "project", projectId: p.id, columnIds: ordered.slice(1) },
      409,
    )
    await req("PUT", "/board/columns/order", {
      scope: "project",
      projectId: p.id,
      columnIds: ordered,
    })
    assert.deepEqual(
      (await local()).columns.map((c: any) => c.id),
      ordered,
    )
    await req("DELETE", "/board/columns/" + start)
    assert.notEqual(
      db.prepare("SELECT board_column_id FROM nodes WHERE id=?").get(old.id)!
        .board_column_id,
      start,
    )
    await mode("global")
    card = (await local()).tasks[0]
    assert.equal(card.boardColumnId, card.globalBoardColumnId)
    assert.equal(
      db
        .prepare("SELECT COUNT(*) n FROM stage_history WHERE stream_id=?")
        .get(task.streamId)!.n,
      1,
    )
    const globalColumns = (await local()).columns
    for (const col of globalColumns.slice(1))
      await req("DELETE", "/board/columns/" + col.id, {
        replacementColumnId: globalColumns[0].id,
      })
    await req("DELETE", "/board/columns/" + globalColumns[0].id, {}, 409)
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
  })
})

it("全局矩阵按项目完整顺序核对相邻卡，拒绝跨项目、隐藏邻居和陈旧版本", async (t) => {
  const { req, make, db } = setup(t)
  const a = await req("POST", "/projects", { name: "甲" }, 201)
  const b = await req("POST", "/projects", { name: "乙" }, 201)
  const first = await make("task", "第一", a.id)
  const other = await make("task", "其他项目", b.id)
  const hidden = await make("task", "隐藏", a.id)
  const last = await make("task", "最后", a.id)
  const moving = await make("task", "移动", a.id)
  const command = {
    ...drag(moving, "global_inbox"), view: { track: "global", filter: a.id },
    afterTaskId: hidden.id, beforeTaskId: last.id,
  }
  const before = snapshot(db)
  for (const invalid of [
    { taskId: other.id }, { afterTaskId: first.id }, { beforeTaskId: other.id },
    { afterTaskId: other.id }, { expectedStageRevision: 2 },
  ]) await req("POST", "/board/moves", { ...command, ...invalid }, 409)
  assert.deepEqual(snapshot(db), before)
  await req("POST", "/board/moves", command)
  const board = await req("GET", "/board?track=global&filter=all")
  assert.deepEqual(board.tasks.map((n: WorkNode) => n.id), [first.id, other.id, hidden.id, moving.id, last.id])
})
