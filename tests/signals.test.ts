import assert from "node:assert/strict"
import { it } from "node:test"
import {
  Board, Canvas, CARD_HEIGHT, CARD_ROW_HEIGHT, CARD_WIDTH, Project, ProjectPreset,
  ProjectIcon, priorityOf, T3_ENGINE_PRESETS, type CryoSpace,
} from "../packages/shared/src"
import { setup } from "./support"
import { createNode, derive, merge, split } from "../apps/server/src/domain/nodes"
import { node } from "../apps/server/src/domain/model"

const boardPath = "/board?track=global&filter=all"

it("重要度和紧急度的 16 种组合映射为一个优先级", () => {
  for (const importance of [0, 1, 2, 3]) {
    const priorities = [0, 1, 2, 3].map((urgency) => priorityOf(importance, urgency))
    assert.deepEqual(priorities, importance < 2 ? [null, null, "P1", "P1"] : ["P2", "P2", "P0", "P0"])
  }
})

it("项目图标、分类色、默认引擎在创建、修改、模板切换、清空时一致", async (t) => {
  const { req, db } = setup(t)
  for (const icon of ["⚡", "1️⃣", "🇨🇳", "👨‍👩‍👧‍👦", "👩🏽‍💻", "rocket"]) assert.equal(ProjectIcon.parse(icon), icon)
  for (const icon of ["", " ", "a ", "e\u0301", "not-an-icon", "a", "👋⚡", "a\n", "\0", "\u200d", "\ufe0f", "\u0300", "a" + "\u0301".repeat(32)])
    await req("POST", "/projects", { name: "无效", icon }, 422)
  const engine = T3_ENGINE_PRESETS[1].engine
  const p = Project.parse(await req("POST", "/projects", {
    name: "演练", icon: "👨‍👩‍👧‍👦", color: "violet", defaultT3Engine: engine,
  }, 201))
  const path = "/projects/" + p.id
  assert.deepEqual([p.icon, p.color, p.defaultT3Engine], ["👨‍👩‍👧‍👦", "violet", engine])
  assert.deepEqual(await req("GET", "/projects"), [p])
  const changed = Project.parse(await req("PATCH", path, { icon: "1️⃣", color: "teal" }))
  assert.deepEqual([changed.icon, changed.color, changed.defaultT3Engine], ["1️⃣", "teal", engine])
  const custom = Project.parse(await req("PUT", path + "/board-mode", { mode: "custom" }))
  assert.deepEqual(custom.defaultT3Engine, engine)
  for (const color of ProjectPreset.options) assert.equal((await req("PATCH", path, { color })).color, color)
  await req("PATCH", path, { color: "mauve" }, 422)
  await req("PATCH", path, { defaultT3Engine: { ...engine, options: [{ id: "apiKey", value: "x" }] } }, 422)
  const cleared = Project.parse(await req("PATCH", path, { color: null, icon: null, defaultT3Engine: null }))
  assert.deepEqual([cleared.icon, cleared.color, cleared.defaultT3Engine], [null, null, null])
  assert.equal(db.prepare("SELECT default_t3_engine_json FROM projects").get()!.default_t3_engine_json, null)
})

it("批次与主线的独立信号按任务汇总，代表状态与深链来自同一有效绑定", async (t) => {
  const { make, req, db } = setup(t)
  const task = await make("task", "汇总")
  await req("POST", "/streams/" + task.streamId + "/stage", { expectedStageRevision: 1, action: "advance" })
  const link = db.prepare(`INSERT INTO t3_thread_links(id,stream_id,t3_thread_id,dispatch_code,
    is_stage_writer,sync_state,run_status_raw,pending_request_count,deep_link)
    VALUES(?,?,?,?,1,?,?,?,?)`)
  link.run("main", task.streamId, "m", "code", "synced", "running", 0, "main")
  for (const [name, state, pending] of [
    ["first", "synced", 2], ["second", "stage_pending", 1], ["error", "error", 0],
    ["stale", "stale", 0], ["detached", "synced", 8], ["cancelled", "synced", 8],
    ["ready", "synced", 8], ["reader", "synced", 8],
  ] as const) {
    const batch = await req("POST", "/tasks/" + task.id + "/batches", { title: name }, 201)
    link.run(name, batch.streams.at(-1).id, name === "error" ? null : name, name, state, "running", pending, name)
  }
  db.exec(`UPDATE t3_thread_links SET detached_at='now' WHERE id='detached';
    UPDATE task_work_streams SET cancelled_at='now' WHERE title='cancelled';
    UPDATE task_work_streams SET handoff_ready_at='now' WHERE title='ready';
    UPDATE t3_thread_links SET is_stage_writer=0 WHERE id='reader';`)
  const read = () => node(db, task.id)
  const all = Board.parse(await req("GET", boardPath))
  assert.equal(all.tasks.length, 1)
  const card = all.tasks[0]
  assert.deepEqual([card.stage, card.streamId, card.stageRevision], ["clarify", task.streamId, 2])
  assert.deepEqual(card.attention, {
    needsMe: true, running: true, abnormal: true, stagePending: true, dispatchFailed: true,
    pendingRequestCount: 3, mainDispatched: true, stalledDays: 0,
  })
  assert.deepEqual([card.t3Status, card.t3DeepLink], ["等你确认", "first"])
  db.exec("UPDATE t3_thread_links SET pending_request_count=1 WHERE id='main'")
  assert.equal(read().t3DeepLink, "main")
  db.exec("UPDATE t3_thread_links SET detached_at='now' WHERE id IN ('main','first','second','error')")
  const stale = read()
  assert.deepEqual([stale.t3Status, stale.t3DeepLink], ["同步中断", "stale"])
  assert.equal(stale.attention?.mainDispatched, true)
  assert.equal(stale.attention?.needsMe, false)
  assert.equal(stale.attention?.running, false)
  assert.equal(stale.attention?.abnormal, true)
  db.exec("UPDATE t3_thread_links SET sync_state='error',last_error='失败',t3_thread_id=NULL WHERE id='stale'")
  assert.equal(read().attention?.abnormal, false)
  assert.equal(read().attention?.dispatchFailed, true)
  db.exec("UPDATE t3_thread_links SET sync_state='synced',last_error=NULL,t3_thread_id='ok' WHERE id='stale'")
  for (const status of ["failed", "interrupted", "running", "active", "queued", "preparing", "starting"]) {
    db.prepare("UPDATE t3_thread_links SET run_status_raw=? WHERE id='stale'").run(status)
    const abnormal = ["failed", "interrupted"].includes(status)
    assert.deepEqual([read().attention?.abnormal, read().attention?.running], [abnormal, !abnormal])
  }
})

it("停滞按最后推进时间计算，冻结保留外部提示，解冻独立重置冷却时间", async (t) => {
  const { make, db, req } = setup(t)
  const note = await make("note", "便签")
  assert.equal(note.attention, null)
  for (const days of [6, 7, 8]) {
    const task = await make("task", String(days))
    db.prepare("UPDATE nodes SET last_progress_at=?,importance=2,urgency=3,mark_color='info' WHERE id=?")
      .run(new Date(Date.now() - days * 86400000).toISOString(), task.id)
  }
  const board = async () => Board.parse(await req("GET", boardPath))
  const first = await board()
  assert.equal(first.stalledThresholdDays, 7)
  assert.deepEqual(first.tasks.map((n) => n.attention.stalledDays), [6, 7, 8])
  await req("PUT", "/cryo/thresholds", { chilled: 8, frozen: 12, freezeDried: 20 })
  assert.equal((await board()).stalledThresholdDays, 8)
  const task = first.tasks[2]
  db.prepare(`INSERT INTO t3_thread_links(id,stream_id,t3_thread_id,is_stage_writer,sync_state,run_status_raw,pending_request_count)
    VALUES('main',?,'linked',1,'synced','running',1)`).run(task.streamId)
  await req("POST", "/evolution/freeze", { nodeIds: [task.id] })
  const frozen = (await board()).tasks[2]
  assert.deepEqual([frozen.status, frozen.attention.running, frozen.attention.needsMe], ["snoozed", true, true])
  await req("POST", "/evolution/unfreeze", { nodeIds: [task.id] })
  const cryo: CryoSpace = await req("GET", "/cryo")
  const thawed = cryo.nodes.find((n) => n.id === task.id)!
  assert.deepEqual([thawed.days, thawed.attention?.stalledDays, thawed.level], [0, 8, "dry"])
  assert.deepEqual([thawed.importance, thawed.urgency, thawed.cardColor], [2, 3, "info"])
  assert.equal(cryo.nodes.find((n) => n.id === note.id)?.attention, null)
  const canvas = Canvas.parse(await req("GET", "/canvas?space=none"))
  assert.deepEqual(canvas.nodes.find((n) => n.id === task.id)?.attention, thawed.attention)
  db.exec("UPDATE task_work_streams SET stage='human_accept'")
  assert.equal((await board()).tasks[0].attention.needsMe, true)
  db.exec("UPDATE task_work_streams SET stage='completed'; UPDATE nodes SET status='completed',completed_at='now' WHERE node_kind='task'")
  assert.ok((await board()).tasks.every((n) => !n.attention.needsMe && !n.attention.running))
})

it("看板、画布与冷藏列表查询次数不随任务数增长", async (t) => {
  const { db, c, req } = setup(t)
  const prepare = t.mock.method(db, "prepare")
  const counts = async () => {
    const result = []
    for (const path of [boardPath, "/canvas?space=none", "/cryo"]) {
      prepare.mock.resetCalls()
      const data = await req("GET", path)
      result.push([(data.tasks ?? data.nodes).length, prepare.mock.callCount()])
      assert.equal(prepare.mock.calls.filter(({ arguments: [sql] }) => sql.includes("JOIN t3_thread_links")).length, 1)
    }
    return result
  }
  createNode(c, { nodeKind: "task", title: "主线" })
  const small = await counts()
  for (let i = 0; i < 100; i++) createNode(c, { nodeKind: "task", title: String(i) })
  const large = await counts()
  assert.deepEqual(large, small.map(([, count]) => [101, count]))
})

it("共享尺寸决定合并、拆分及派生坐标，自动落点避开同空间其他节点", (t) => {
  const { c, db } = setup(t)
  assert.deepEqual([CARD_WIDTH, CARD_HEIGHT, CARD_ROW_HEIGHT], [288, 72, 96])
  const idea = createNode(c, { nodeKind: "idea", title: "源", x: 0, y: 0 })
  const other = createNode(c, { nodeKind: "idea", title: "并入", x: 0, y: 120 })
  const mark = createNode(c, { nodeKind: "note", title: "已有节点", x: 296, y: 0 })
  const children = split(c, { sourceId: idea.id, children: [{ title: "甲" }, { title: "乙" }] }).children
  assert.deepEqual(children.map(({ x, y }) => [x, y]), [[328, 96], [328, 192]])
  const parent = merge(c, { sourceIds: [idea.id, other.id], title: "汇总" })
  assert.deepEqual([parent.x, parent.y], [320, 368])
  createNode(c, { nodeKind: "note", title: "占位", x: 584, y: 368 })
  const task = derive(c, parent.id, { title: "下游" }, true)
  assert.deepEqual([task.x, task.y], [648, 464])
  assert.deepEqual(node(db, mark.id), mark)
})

it("项目与五类卡片接受六位 HEX、白名单图标和单个 Emoji，复制和冷藏室保持一致", async (t) => {
  const { req } = setup(t)
  const style = { icon: "star", iconColor: "#123abc" }
  const p = Project.parse(await req("POST", "/projects", { name: "风格", ...style, color: "#ABCdef" }, 201))
  assert.deepEqual([p.icon, p.iconColor, p.color], ["star", "#123abc", "#ABCdef"])
  const cards = []
  for (const nodeKind of ["idea", "note", "proposal", "requirement", "task"]) {
    const created = await req("POST", "/nodes", {
      projectId: p.id, nodeKind, title: nodeKind, ...style, cardColor: "#1234Ab",
    }, 201)
    const path = "/nodes/" + created.id
    const copy = await req("POST", path + "/duplicate", undefined, 201)
    assert.deepEqual([copy.icon, copy.iconColor, copy.cardColor], ["star", "#123abc", "#1234Ab"])
    const changed = await req("PATCH", path, { icon: "👩🏽‍💻", iconColor: null, cardColor: "info" })
    assert.deepEqual([changed.icon, changed.iconColor, changed.cardColor], ["👩🏽‍💻", null, "info"])
    cards.push(created.id, copy.id)
  }
  const cryo = await req("GET", "/cryo")
  assert.equal(cryo.nodes.length, cards.length)
  for (const item of cryo.nodes) {
    const saved = (await req("GET", "/nodes/" + item.id)).node
    assert.deepEqual([item.icon, item.iconColor, item.cardColor], [saved.icon, saved.iconColor, saved.cardColor])
  }
  for (const bad of ["#abc", "red", " #aaddff", "#12345678", "var(--color)", "url(x)"]) {
    await req("PATCH", "/projects/" + p.id, { color: bad }, 422)
    await req("PATCH", "/nodes/" + cards[0], { iconColor: bad }, 422)
    await req("PATCH", "/nodes/" + cards[0], { cardColor: bad }, 422)
  }
  for (const icon of ["constructor", "alert-circle", "123", "🐭🐭", "字", "<svg>"])
    await req("PATCH", "/nodes/" + cards[0], { icon }, 422)
})
