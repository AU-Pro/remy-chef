import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { Board, BoardDivider, WorkNode, type BoardMove } from "../packages/shared/src"
import { transition } from "../apps/server/src/domain/stages"
import { move } from "../apps/server/src/domain/board"
import { context } from "../apps/server/src/domain/model"
import { archive } from "../apps/server/src/domain/nodes"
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

describe("归档任务摘要", () => {
  it("属性和画布归档按时间、事件顺序倒排，隔离项目、无项目与需求迷你板", async (t) => {
    const { req, make } = setup(t)
    const project = await req("POST", "/projects", { name: "有归档" }, 201)
    const parent = await make("requirement", "需求", project.id)
    const child = await req("POST", "/requirements/" + parent.id + "/tasks", { title: "子任务" }, 201)
    const face = {
      title: "很长的归档任务标题".repeat(20), icon: "rocket", iconColor: "rose",
      cardColor: "plum", cardWash: "deeper", borderWidth: 3, borderColor: "#ab12EF",
    }
    const task = await req("POST", "/nodes", {
      projectId: project.id, nodeKind: "task", ...face, bodyMd: "正文", targetVersion: "私有版本",
    }, 201)
    const loose = await make("task", "无项目")
    const note = await make("note", "画布便签", project.id)
    const global = "/board?track=global&filter="
    const local = "/board?track=project&filter=" + project.id
    const read = async (path: string) => Board.parse(await req("GET", path))
    const ids = async (path: string) => (await read(path)).archivedTasks.map((item) => item.id)
    const clock = new Date("2026-12-25T04:30:00.000Z")
    t.mock.timers.enable({ apis: ["Date"], now: clock.getTime() })
    await req("DELETE", "/nodes/" + child.id)
    await req("POST", "/canvas/delete", { space: project.id, edgeIds: [], nodeIds: [task.id, note.id] })
    t.mock.timers.tick(50)
    await req("DELETE", "/nodes/" + loose.id)
    const full = await read(global + "all")
    assert.deepEqual(full.archivedTasks.map((item) => item.id), [loose.id, task.id, child.id])
    assert.deepEqual(full.archivedTasks[1], { id: task.id, projectId: project.id, archivedAt: clock.toISOString(), ...face })
    assert.deepEqual(full.tasks, [])
    assert.deepEqual(full.lineage, {})
    assert.ok(full.columns.every((column) => column.activeCount === 0))
    assert.deepEqual((await req("GET", "/pipeline?space=all")).tasks, { active: 0, completed: 0, total: 0 })
    assert.deepEqual(await ids(global + "none"), [loose.id])
    assert.deepEqual(await ids(global + project.id), [task.id, child.id])
    assert.deepEqual(await ids(local), [task.id, child.id])
    assert.deepEqual(await ids(local + "&requirementId=" + parent.id), [])
    await req("PUT", "/projects/" + project.id + "/board-mode", { mode: "custom" })
    assert.deepEqual(await ids(local), [task.id, child.id])
    await req("DELETE", "/projects/" + project.id)
    assert.deepEqual(await ids(global + "all"), [loose.id])
    await req("GET", local, undefined, 404)
    await req("POST", "/projects/" + project.id + "/restore")
    assert.deepEqual(await ids(local), [task.id, child.id])
  })

  it("已派发任务仅人工可归档，不写阶段、不停止 T3、不能作为活动卡移动", async (t) => {
    const { db, make, req } = setup(t)
    const task = await make("task", "等待报告")
    db.prepare(`INSERT INTO t3_thread_links(id,stream_id,dispatch_code,is_stage_writer,sync_state,awaiting_report)
      VALUES('pending',?,'dispatch',1,'stage_pending',1)`).run(task.streamId)
    const before = snapshot(db)
    for (const actorKind of ["agent", "bridge"] as const) {
      const caller = context(db, { actorKind, actorId: "test", source: "http" })
      assert.throws(() => archive(caller, task.id), { status: 409 })
    }
    await req("DELETE", "/nodes/" + task.id, { archiveSource: "undo_create" }, 422)
    assert.deepEqual(snapshot(db), before)
    await req("DELETE", "/nodes/" + task.id)
    await req("POST", "/board/moves", drag(task, "global_plan"), 409)
    const after = snapshot(db)
    for (const table of ["task_work_streams", "stage_history", "t3_thread_links"])
      assert.deepEqual(after[table], before[table])
    assert.deepEqual([after.nodes[0].status, after.nodes[0].completed_at], ["open", null])
    assert.deepEqual(after.activity_events.slice(before.activity_events.length).map((e) => e.type), ["node.archived"])
  })
})

describe("手动泳道挡板", () => {
  it("按项目行和实际列隔离，继承模板两边共用，自定义列独立，项目恢复后原样显示", async (t) => {
    const { req, make, db } = setup(t)
    const { id: projectId } = await req("POST", "/projects", { name: "自定义" }, 201)
    const task = await make("task", "锚点", projectId)
    await make("task", "下方", projectId)
    const loose = await make("task", "无项目")
    const global = "/board?track=global&filter="
    const local = "/board?track=project&filter=" + projectId
    const read = async (path: string) => Board.parse(await req("GET", path))
    const input = { projectId, columnId: task.globalBoardColumnId, afterTaskId: task.id }
    const before = await read(local)
    const shared = BoardDivider.parse(await req("POST", "/board/dividers", input, 201))
    const unassigned = await req("POST", "/board/dividers", {
      ...input, projectId: null, afterTaskId: loose.id,
    }, 201)
    assert.deepEqual(await read(local), { ...before, dividers: [shared] })
    assert.deepEqual((await read(global + projectId)).dividers, [shared])
    assert.deepEqual((await read(global + "none")).dividers, [unassigned])
    assert.equal((await read(global + "all")).dividers!.length, 2)
    const snapshotBefore = snapshot(db)
    for (const invalid of [{}, { projectId: null }, { columnId: "global_done" }, { afterTaskId: loose.id }])
      await req("POST", "/board/dividers", { ...input, ...invalid }, 409)
    await req("POST", "/board/dividers", { ...input, projectId: null, afterTaskId: loose.id }, 409)
    assert.deepEqual(snapshot(db), snapshotBefore)
    const mode = "/projects/" + projectId + "/board-mode"
    await req("PUT", mode, { mode: "custom" })
    const customBoard = await read(local)
    assert.deepEqual(customBoard.dividers, [])
    const custom = await req("POST", "/board/dividers", {
      ...input, columnId: customBoard.tasks.find((n) => n.id === task.id)!.boardColumnId,
    }, 201)
    assert.deepEqual((await read(local)).dividers, [custom])
    assert.deepEqual((await read(global + projectId)).dividers, [shared])
    await req("DELETE", "/projects/" + projectId)
    assert.deepEqual((await read(global + "all")).dividers, [unassigned])
    await req("DELETE", "/board/dividers/" + shared.id, {}, 404)
    await req("POST", "/projects/" + projectId + "/restore")
    assert.deepEqual((await read(local)).dividers, [custom])
    assert.deepEqual((await read(global + projectId)).dividers, [shared])
    await req("PUT", mode, { mode: "global" })
    assert.deepEqual((await read(local)).dividers, [shared])
    await req("DELETE", "/board/dividers/" + custom.id, {}, 404)
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
  })

  it("挡板跟随上方任务，排到末尾、移出原列和筛选不会转移或删除记录", async (t) => {
    const { req, make } = setup(t)
    const first = await make("task", "甲")
    const second = await make("task", "乙")
    const requirement = await make("requirement", "不相干的需求")
    const columnId = first.globalBoardColumnId
    const input = { projectId: null, columnId, afterTaskId: first.id }
    await req("POST", "/board/dividers", { ...input, afterTaskId: requirement.id }, 409)
    const divider = await req("POST", "/board/dividers", input, 201)
    const path = "/board?track=global&filter=none"
    const read = async () => Board.parse(await req("GET", path))
    await req("POST", "/board/moves", { ...drag(first, columnId), afterTaskId: second.id })
    assert.deepEqual((await read()).tasks.map((task) => task.id), [second.id, first.id])
    assert.deepEqual((await read()).dividers, [divider])
    const column = await req("POST", "/board/columns", { name: "暂存", scope: "global" }, 201)
    const moved = await req("POST", "/board/moves", drag(first, column.id))
    assert.deepEqual((await read()).dividers, [divider])
    assert.deepEqual((await req("GET", path + "&requirementId=" + requirement.id)).tasks, [])
    await req("POST", "/board/moves", { ...drag(moved, columnId), beforeTaskId: second.id })
    const restored = await read()
    assert.deepEqual(restored.dividers, [divider])
    assert.deepEqual(restored.tasks.map((n) => [n.id, n.stageRevision]), [[first.id, 1], [second.id, 1]])
    await req("DELETE", "/board/dividers/" + divider.id, {})
    assert.deepEqual((await read()).dividers, [])
  })
})

describe("人工拖动调整主线", () => {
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
    await req("POST", "/board/moves", { ...drag(coding, "global_plan"), action: "advance" }, 409)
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
    await req("POST", "/board/moves", drag(accept, "global_plan"), 409)
    await req("POST", "/board/moves", { ...drag(accept, "global_plan"), action: "return", reason: " " }, 409)
    const done = await req("POST", "/board/moves", { ...drag(accept, "global_done"), action: "accept" })
    assert.equal(done.status, "completed")
    await req("POST", "/board/moves", drag(done, "global_accept"), 409)
    await req("POST", "/board/moves", drag(done, "global_inbox"), 409)
  })

  it("方案、执行可在同轮拖回，跨列只记录实际起止，人工验收退回仍开新一轮", async (t) => {
    const { db, req, make } = setup(t)
    let task = await make("task", "迭代方案")
    const step = async (to: string, stage: string, revision: number) => {
      task = await req("POST", "/board/moves", drag(task, to))
      assert.deepEqual([task.stage, task.stageRevision, task.roundNo, task.globalBoardColumnId, task.boardColumnId],
        [stage, revision, 1, to, to])
    }
    await step("global_plan", "plan", 2)
    await step("global_inbox", "clarify", 3)
    await step("global_build", "coding", 4)
    await step("global_plan", "plan", 5)
    await step("global_build", "coding", 6)
    await step("global_inbox", "clarify", 7)
    await step("global_accept", "human_accept", 8)
    task = await req("POST", "/board/moves", { ...drag(task, "global_plan"), action: "return", reason: "补需求" })
    assert.deepEqual([task.stage, task.stageRevision, task.roundNo], ["plan", 9, 2])
    const back = await req("POST", "/board/moves", drag(task, "global_inbox"))
    assert.deepEqual([back.stage, back.stageRevision, back.roundNo], ["clarify", 10, 2])
    const history = db.prepare(`SELECT stage_revision,round_no,from_stage,to_stage,action FROM stage_history
      WHERE stream_id=? AND action IN ('entered','returned') ORDER BY stage_revision`).all(task.streamId)
    assert.deepEqual(history.map((h) => Object.values(h)), [
      [1, 1, null, "clarify", "entered"], [3, 1, "plan", "clarify", "entered"],
      [5, 1, "coding", "plan", "entered"], [7, 1, "coding", "clarify", "entered"],
      [9, 2, "human_accept", "plan", "returned"], [10, 2, "plan", "clarify", "entered"],
    ])
    const process = await req("GET", "/tasks/" + task.id + "/process")
    assert.equal(process.history.at(-1).summary, "从规划拖回澄清")
    assert.equal(process.events[0].type, "stage.entered")
    assert.equal(JSON.parse(process.events[0].payloadJson).summary, "从规划拖回澄清")
  })

  it("回退仅限人工拖动，冻结、旧版本和详情命令均不能改阶段", async (t) => {
    const { db, req, make } = setup(t)
    const task = await make("task", "人工回退")
    const testing = await req("POST", "/board/columns", {
      scope: "global", name: "执行末尾", boundStages: ["testing"],
    }, 201)
    const current = await req("POST", "/board/moves", drag(task, testing.id))
    const back = drag(current, "global_plan")
    const before = snapshot(db)
    for (const actorKind of ["agent", "bridge"] as const)
      assert.throws(() => move(context(db, { actorKind, actorId: "local", source: "http" }), back), { status: 409 })
    await req("POST", "/board/moves", { ...back, action: "moveBack" }, 422)
    await req("POST", "/board/moves", { ...back, action: "return", reason: "不能当作验收退回" }, 409)
    const path = "/streams/" + task.streamId + "/stage"
    await req("POST", path, { action: "moveBack", toStage: "plan", expectedStageRevision: 2 }, 422)
    await req("POST", path, { action: "advance", toStage: "plan", expectedStageRevision: 2 }, 409)
    const stale = await req("POST", "/board/moves", { ...back, expectedStageRevision: 1 }, 409)
    assert.equal(stale.error.code, "revision_conflict")
    assert.deepEqual(snapshot(db), before)
    await req("POST", "/evolution/freeze", { nodeIds: [task.id] })
    const frozen = snapshot(db)
    await req("POST", "/board/moves", back, 409)
    assert.deepEqual(snapshot(db), frozen)
    await req("POST", "/evolution/unfreeze", { nodeIds: [task.id] })
    assert.equal((await req("POST", "/board/moves", back)).stage, "plan")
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
    const required = await req("POST", batches, { title: "必需" }, 201)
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
    const batch = required.streams.find((s: { title: string }) => s.title === "必需")
    const plan = await req("POST", "/streams/" + batch.id + "/stage", {
      action: "advance", expectedStageRevision: 1,
    })
    assert.equal(plan.stage, "plan")
    const projectedPlan = snapshot(db)
    await req("POST", "/board/moves", drag(plan, "global_inbox"), 409)
    assert.deepEqual(snapshot(db), projectedPlan)
  })
})

describe("6 · 双轨投影、筛选排序、模板往返与删列", () => {
  it("默认关闭边框，新建和复制保留自选色，宽度、跟随项目和底色可独立更新", async (t) => {
    const { req, db, make } = setup(t)
    const project = await req("POST", "/projects", { name: "项目", color: "rose" }, 201)
    const plain = WorkNode.parse(await make("task", "默认", project.id))
    assert.deepEqual([plain.borderWidth, plain.borderColor], [0, null])
    const card = WorkNode.parse(await req("POST", "/nodes", {
      nodeKind: "idea", projectId: project.id, title: "新建", cardColor: "blue", cardWash: "fade",
      borderWidth: 4, borderColor: "#00ffAB",
    }, 201))
    const path = "/nodes/" + card.id
    const copy = WorkNode.parse(await req("POST", path + "/duplicate", {}, 201))
    const colors = (n: WorkNode) => [n.borderWidth, n.borderColor, n.cardColor, n.cardWash]
    const edit = async (patch: object) => colors(WorkNode.parse(await req("PATCH", path, patch)))
    assert.deepEqual(colors(card), [4, "#00ffAB", "blue", "fade"])
    assert.deepEqual(colors(copy), colors(card))
    assert.deepEqual(await edit({ borderWidth: 0 }), [0, "#00ffAB", "blue", "fade"])
    assert.deepEqual(await edit({ borderWidth: 2, borderColor: null }), [2, null, "blue", "fade"])
    await req("PATCH", "/projects/" + project.id, { color: "#123456" })
    assert.deepEqual(colors((await req("GET", path)).node), [2, null, "blue", "fade"])
    assert.deepEqual(colors((await req("GET", "/nodes/" + copy.id)).node), colors(card))
    assert.deepEqual(await edit({ borderColor: "citron" }), [2, "citron", "blue", "fade"])
    assert.deepEqual(await edit({ cardColor: null, cardWash: null }), [2, "citron", null, null])
    assert.deepEqual(await edit({ borderWidth: 1 }), [1, "citron", null, null])
    const before = snapshot(db)
    for (const invalid of [
      ...[-1, 5, 1.5, "2", null].map((borderWidth) => ({ borderWidth })),
      ...["rose", "url(x)", "#fff", "#ffzz00", 1].map((borderColor) => ({ borderColor })),
    ]) {
      await req("POST", "/nodes", { nodeKind: "task", title: "非法", ...invalid }, 422)
      await req("PATCH", path, invalid, 422)
    }
    assert.deepEqual(snapshot(db), before)
  })
  it("详情、画布、主板、迷你板和 Task 流程共享卡片颜色与边框", async (t) => {
    const { req, make } = setup(t)
    const parent = await make("requirement", "小组")
    const child = await req("POST", "/requirements/" + parent.id + "/tasks", { title: "任务" }, 201)
    await req("PATCH", "/nodes/" + child.id, {
      cardColor: "tangerine", cardWash: "deeper", borderWidth: 3, borderColor: "plum",
    })
    const board = "/board?track=global&filter=all"
    for (const n of [
      (await req("GET", "/nodes/" + child.id)).node,
      (await req("GET", "/canvas?space=none")).nodes.find((n: any) => n.id === child.id),
      (await req("GET", board)).tasks[0],
      (await req("GET", board + "&requirementId=" + parent.id)).tasks[0],
      (await req("GET", "/tasks/" + child.id + "/process")).node,
    ]) assert.deepEqual([n.cardColor, n.cardWash, n.borderWidth, n.borderColor], ["tangerine", "deeper", 3, "plum"])
  })
  it("泳道仍仅接受原六色，新增卡色和 HEX 均被接口及数据库拒绝", async (t) => {
    const { req, db } = setup(t)
    const path = "/board/columns"
    for (const colorToken of ["blue", "teal", "lime", "citron", "tangerine", "mocha", "pink", "plum", "#123456"]) {
      await req("POST", path, { scope: "global", name: "非法配色", colorToken }, 422)
      await req("PATCH", path + "/global_inbox", { colorToken }, 422)
      assert.throws(() => db.prepare("UPDATE board_columns SET color_token=? WHERE id='global_inbox'").run(colorToken), /CHECK/)
    }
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

describe("人工直接完成", () => {
  it("从看板完成已派发主线，同步双轨，保留待回报并只记真实起止", async (t) => {
    const { req, db } = setup(t)
    const project = await req("POST", "/projects", { name: "自定义流程" }, 201)
    await req("PUT", "/projects/" + project.id + "/board-mode", { mode: "custom" })
    const parent = await req("POST", "/nodes", { projectId: project.id, nodeKind: "requirement", title: "单独完结" }, 201)
    const task = await req("POST", "/requirements/" + parent.id + "/tasks", { title: "直接完成" }, 201)
    const other = await req("POST", "/nodes", { nodeKind: "task", title: "列内邻居" }, 201)
    const cmd = { action: "complete", expectedStageRevision: 1 }
    await req("POST", "/streams/" + other.streamId + "/stage", cmd)
    db.prepare(`INSERT INTO t3_thread_links(id,stream_id,dispatch_code,is_stage_writer,sync_state,awaiting_report)
      VALUES('pending',?,'dispatch',1,'stage_pending',1)`).run(task.streamId)
    const completed = await req("POST", "/board/moves", {
      ...drag(task, "global_done"), ...cmd, beforeTaskId: other.id,
    })
    assert.deepEqual([completed.status, completed.stage, completed.stageRevision, completed.roundNo],
      ["completed", "completed", 2, 1])
    assert.ok(completed.completedAt)
    assert.equal(completed.archivedAt, null)
    assert.equal(completed.globalBoardColumnId, "global_done")
    assert.equal(completed.globalBoardPosition, 0)
    const local = await req("GET", "/board?track=project&filter=" + project.id)
    const done = local.columns.find((column: { boundStages: string[] }) => column.boundStages.includes("completed"))
    assert.equal(completed.boardColumnId, done.id)
    assert.equal(local.tasks[0].stage, "completed")
    const details = await req("GET", "/nodes/" + parent.id)
    assert.equal(details.node.status, "open")
    assert.equal(details.canComplete, true)
    const process = await req("GET", "/tasks/" + task.id + "/process")
    assert.equal(process.history.length, 2)
    const entry = process.history.at(-1)
    assert.deepEqual([entry.fromStage, entry.toStage, entry.action, entry.summary],
      ["clarify", "completed", "entered", "从澄清直接完成"])
    assert.equal(process.events[0].type, "stage.complete")
    assert.deepEqual(Object.values(db.prepare("SELECT sync_state,awaiting_report FROM t3_thread_links").get()!), ["stage_pending", 1])
    const before = snapshot(db)
    await req("POST", "/streams/" + task.streamId + "/stage", { ...cmd, expectedStageRevision: 2 }, 409)
    assert.deepEqual(snapshot(db), before)
  })

  it("详情允许跳过验收，必需批次交付前拒绝，未交付的可选批次不影响主线", async (t) => {
    const { req, db, make } = setup(t)
    const task = await make("task", "核对交付")
    const path = "/streams/" + task.streamId + "/stage"
    const batchPath = "/tasks/" + task.id + "/batches"
    const required = (await req("POST", batchPath, { title: "必需" }, 201)).streams[1]
    await req("POST", batchPath, { title: "可选", required: false }, 201)
    const cmd = { action: "complete", expectedStageRevision: 1 }
    const batch = "/streams/" + required.id + "/stage"
    const before = snapshot(db)
    await req("POST", batch, cmd, 409)
    await req("POST", path, cmd, 409)
    await req("POST", "/board/moves", { ...drag(task, "global_done"), ...cmd }, 409)
    assert.deepEqual(snapshot(db), before)
    for (let rev = 1; rev <= 6; rev++) {
      await req("POST", batch, { action: "advance", expectedStageRevision: rev })
    }
    const done = await req("POST", path, cmd)
    assert.deepEqual([done.stage, done.boardColumnId, done.globalBoardColumnId], ["completed", "global_done", "global_done"])
  })

  it("缺少完成绑定的模板保留原列，不阻止另一个看板或详情直接完成", async (t) => {
    const { req, make } = setup(t)
    const project = await req("POST", "/projects", { name: "自选列" }, 201)
    await req("PUT", "/projects/" + project.id + "/board-mode", { mode: "custom" })
    const local = await req("GET", "/board?track=project&filter=" + project.id)
    const done = local.columns.find((column: { boundStages: string[] }) => column.boundStages.includes("completed"))
    await req("PATCH", "/board/columns/" + done.id, { boundStages: [] })
    const task = await make("task", "全局看板完成", project.id)
    const moved = await req("POST", "/board/moves", { ...drag(task, "global_done"), action: "complete" })
    assert.equal(moved.status, "completed")
    assert.equal(moved.globalBoardColumnId, "global_done")
    assert.equal(moved.boardColumnId, task.boardColumnId)

    await req("PATCH", "/board/columns/global_done", { boundStages: [] })
    const other = await make("task", "详情完成", project.id)
    const cmd = { action: "complete", expectedStageRevision: other.stageRevision }
    await req("POST", "/board/moves", { ...drag(other, "global_done"), ...cmd }, 409)
    const completed = await req("POST", "/streams/" + other.streamId + "/stage", cmd)
    assert.equal(completed.status, "completed")
    assert.equal(completed.globalBoardColumnId, other.globalBoardColumnId)
    assert.equal(completed.boardColumnId, other.boardColumnId)
  })

  it("拒绝非人工、过期、冻结、错误列和状态不一致，且不写入任何记录", async (t) => {
    const { req, db, make } = setup(t)
    const task = await make("task", "权限")
    const path = "/streams/" + task.streamId + "/stage"
    const cmd = { action: "complete" as const, expectedStageRevision: 1 }
    const moveCmd = { ...drag(task, "global_done"), ...cmd }
    const before = snapshot(db)
    for (const actorKind of ["agent", "bridge"] as const) {
      const caller = context(db, { actorKind, actorId: "local", source: "http" })
      assert.throws(() => move(caller, moveCmd), { status: 409 })
      assert.throws(() => transition(caller, task.streamId, cmd), { status: 409 })
    }
    await req("POST", path, { ...cmd, actorKind: "human" }, 422)
    await req("POST", path, { ...cmd, toStage: "testing" }, 409)
    await req("POST", path, { ...cmd, expectedStageRevision: 2 }, 409)
    for (const extra of [{ fromColumnId: "global_plan" }, { toColumnId: "global_build" },
      { toColumnId: "global_inbox" }, { afterTaskId: task.id }, { expectedStageRevision: 42 }])
      await req("POST", "/board/moves", { ...moveCmd, ...extra }, 409)
    assert.deepEqual(snapshot(db), before)
    await req("POST", "/evolution/freeze", { nodeIds: [task.id] })
    for (const sql of [
      "SELECT 1",
      "UPDATE nodes SET status='open' WHERE cryo_override='frozen'",
    ]) {
      db.exec(sql)
      const state = snapshot(db)
      await req("POST", path, cmd, 409)
      await req("POST", "/board/moves", moveCmd, 409)
      assert.deepEqual(snapshot(db), state)
    }
  })
})
