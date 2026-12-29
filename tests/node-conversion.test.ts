import assert from "node:assert/strict"
import { it } from "node:test"
import { context, node } from "../apps/server/src/domain/model"
import { convertNode } from "../apps/server/src/domain/nodes"
import { Canvas, WorkNode, type NodeKind } from "../packages/shared/src"
import { setup, snapshot } from "./support"

function requestConversion(req: ReturnType<typeof setup>["req"]) {
  return (card: WorkNode, toKind: NodeKind, status = 200) => req("POST", "/nodes/" + card.id + "/convert", {
    fromKind: card.nodeKind, toKind, expectedBodyRevision: card.bodyRevision, space: card.projectId ?? "none",
  }, status)
}

it("提案、需求和 Task 原位双向转换，保留内容和引用，复用主线并同步两条看板排序", async (t) => {
  const { req, db, make } = setup(t)
  const convert = requestConversion(req)
  const { id: projectId } = await req("POST", "/projects", { name: "原位转换" }, 201)
  await req("PUT", "/projects/" + projectId + "/board-mode", { mode: "custom" })
  const frame = await req("POST", "/frames", { projectId, title: "组", x: 0, y: 0, width: 500, height: 500 }, 201)
  const initial = await req("POST", "/nodes", {
    projectId, nodeKind: "proposal", title: "原提案", bodyMd: "原文", importance: 6, urgency: 4, targetVersion: "v6",
    cardColor: "lime", cardWash: "fade",
  }, 201)
  const layout = await req("PATCH", "/canvas/layout", {
    space: projectId, frames: [], nodes: [{ id: initial.id, frameId: frame.id, expectedLayoutRevision: 1, x: 111, y: 222 }],
  })
  const original = layout.nodes[0]
  const note = await make("note", "说明", projectId)
  await req("POST", "/edges", {
    sourceNodeId: note.id, targetNodeId: original.id, sourceSide: "top", targetSide: "bottom",
  }, 201)
  const canvas = async () => Canvas.parse(await req("GET", "/canvas?space=" + projectId))
  const edges = (await canvas()).edges
  const global = await make("task", "无项目")
  const first = await make("task", "首张", projectId)
  const requirement = await convert(original, "requirement")
  const task = WorkNode.parse(await convert(requirement, "task"))
  for (const card of [requirement, task])
    assert.deepEqual([card.cardColor, card.cardWash], ["lime", "fade"])
  assert.equal(task.nodeKind, "task")
  assert.equal(task.stage, "clarify")
  assert.equal(task.boardColumnId, first.boardColumnId)
  assert.equal(task.globalBoardColumnId, global.globalBoardColumnId)
  assert.notEqual(task.boardColumnId, task.globalBoardColumnId)
  assert.deepEqual([task.boardPosition, task.globalBoardPosition], [1, 2])
  const next = await make("task", "排在后面", projectId)
  const process = () => req("GET", "/tasks/" + task.id + "/process")
  const history = (await process()).history
  assert.equal(history.length, 1)
  await req("PATCH", "/nodes/" + task.id, { cardColor: "success", cardWash: "deeper", icon: "rocket", iconColor: "#DE8765" })
  const back = WorkNode.parse(await convert(task, "requirement"))
  for (const key of [
    "streamId", "stage", "roundNo", "stageRevision", "boardColumnId", "boardPosition",
    "globalBoardColumnId", "globalBoardPosition",
  ] as const) assert.equal(back[key], null, key)
  await req("GET", "/tasks/" + task.id + "/process", undefined, 404)
  await req("POST", "/streams/" + task.streamId + "/stage", { action: "advance", expectedStageRevision: 1 }, 404)
  assert.deepEqual([node(db, next.id).boardPosition, node(db, next.id).globalBoardPosition], [1, 2])
  const board = () => req("GET", "/board?track=project&filter=" + projectId)
  assert.deepEqual((await board()).tasks.map((n: WorkNode) => n.id), [first.id, next.id])
  const proposal = await convert(back, "proposal")
  for (const card of [requirement, task, back, proposal])
    for (const key of ["id", "title", "bodyMd", "bodyRevision", "projectId", "importance", "urgency",
      "targetVersion", "canvasFrameId", "x", "y", "layoutRevision", "createdAt"])
      assert.equal(card[key], original[key], key)
  assert.deepEqual((await canvas()).edges, edges)
  const resumed = await convert(await convert(proposal, "requirement"), "task")
  for (const n of [back, proposal, resumed])
    assert.deepEqual([n.cardColor, n.cardWash, n.icon, n.iconColor], ["success", "deeper", "rocket", "#DE8765"])
  assert.equal(resumed.streamId, task.streamId)
  assert.deepEqual((await process()).history, history)
  assert.deepEqual((await board()).tasks.map((n: WorkNode) => n.id), [first.id, next.id, task.id])
  assert.equal(db.prepare("SELECT count(*) n FROM task_work_streams WHERE task_node_id=?").get(task.id)!.n, 1)
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
})

it("转换校验身份、空间、来源、相邻类型、状态和正文版本，主线初始化失败整笔回滚", async (t) => {
  const { db, make, req } = setup(t)
  const n = await make("requirement", "需求")
  const path = "/nodes/" + n.id + "/convert"
  const input = { fromKind: "requirement", toKind: "task", space: "none", expectedBodyRevision: 1 } as const
  const before = snapshot(db)
  const agent = context(db, { actorKind: "agent", actorId: "test", source: "cli" })
  assert.throws(() => convertNode(agent, n.id, input), /人工/)
  for (const extra of [{ fromKind: "proposal" }, { space: "other" }])
    await req("POST", path, { ...input, ...extra }, 409)
  for (const extra of [{ toKind: "requirement" }, { toKind: "note" }, { actorKind: "human" },
    { expectedBodyRevision: undefined }, { space: undefined }])
    await req("POST", path, { ...input, ...extra }, 422)
  db.exec("CREATE TRIGGER fail_stream BEFORE INSERT ON task_work_streams BEGIN SELECT RAISE(ABORT,'test'); END")
  const log = t.mock.method(console, "error", () => {})
  await req("POST", path, input, 500)
  log.mock.restore()
  db.exec("DROP TRIGGER fail_stream")
  assert.deepEqual(snapshot(db), before)
  const convert = requestConversion(req)
  await convert(await make("proposal", "不能跳级"), "task", 422)
  await convert(await make("idea", "议题"), "proposal", 422)
  await convert(await make("note", "便签"), "requirement", 422)
  const saved = await req("PATCH", "/nodes/" + n.id, { bodyMd: "更新", expectedBodyRevision: 1 })
  assert.equal((await req("POST", path, input, 409)).error.code, "revision_conflict")
  await req("POST", "/evolution/freeze", { nodeIds: [n.id] })
  assert.match((await convert(saved, "task", 409)).error.message, /开放/)
  await req("DELETE", "/nodes/" + n.id)
  await convert(saved, "task", 404)
})

it("提案和需求可保留派生的子任务，进度及上游类型随原卡同步，不兼容的已归档关系也要拦截", async (t) => {
  const { req, make, db } = setup(t)
  const convert = requestConversion(req)
  const p = await make("proposal", "入口")
  const child = await req("POST", "/evolution/quick-task", { sourceId: p.id, title: "行动" }, 201)
  const lineage = async () => (await req("GET", "/board?track=global&filter=all")).lineage[child.id]
  const progress = async () => (await req("GET", "/canvas?space=none")).progress[p.id]
  const process = () => req("GET", "/tasks/" + child.id + "/process")
  assert.equal((await lineage()).origin.id, p.id)
  const parent = await convert(p, "requirement")
  assert.deepEqual(await progress(), { total: 1, completed: 0, ratio: 0 })
  assert.equal((await lineage()).requirement.id, p.id)
  assert.equal((await process()).parent.id, p.id)
  await convert(parent, "proposal")
  assert.equal(await progress(), undefined)
  assert.equal((await process()).parent, null)
  assert.equal((await lineage()).origin.nodeKind, "proposal")
  assert.match((await convert(child, "requirement", 409)).error.message, /请先解除派生关系/)
  await req("DELETE", "/nodes/" + child.id)
  const promoted = await convert(p, "requirement")
  const blocked = (await convert(promoted, "task", 409)).error.message
  assert.match(blocked, /已归档卡片的派生关系.*不可见/)
  assert.doesNotMatch(blocked, /请先解除/)
  const merged = await make("proposal", "合并源")
  const other = await make("idea", "另一条")
  const requirement = await req("POST", "/evolution/merge", { sourceIds: [merged.id, other.id], title: "合并" }, 201)
  await convert(merged, "requirement", 409)
  await req("DELETE", "/nodes/" + merged.id)
  assert.match((await convert(requirement, "proposal", 409)).error.message, /已归档卡片的合并关系/)
  await req("DELETE", "/nodes/" + other.id)
  assert.match((await convert(requirement, "proposal", 409)).error.message, /合并/)
  await convert(requirement, "task", 409)
  const split = await make("proposal", "拆分源")
  const { children } = await req("POST", "/evolution/split", {
    sourceId: split.id, children: [{ title: "甲" }, { title: "乙" }],
  }, 201)
  assert.match((await convert(split, "requirement", 409)).error.message, /拆分/)
  await req("DELETE", "/nodes/" + split.id)
  await convert(children[0], "requirement", 409)
  assert.equal(db.prepare("SELECT count(*) n FROM node_edges").get()!.n, 5)
})

it("已推进后拖回澄清、已取消的批次和已解绑的派发都阻止 Task 回退", async (t) => {
  const { db, make, req } = setup(t)
  const convert = requestConversion(req)
  const task = await make("task", "曾经推进")
  const advanced = await req("POST", "/streams/" + task.streamId + "/stage", { action: "advance", expectedStageRevision: 1 })
  const returned = await req("POST", "/board/moves", {
    view: { track: "global", filter: "all" }, taskId: task.id, expectedStageRevision: 2,
    fromColumnId: advanced.boardColumnId, toColumnId: task.boardColumnId,
  })
  assert.equal(returned.stage, "clarify")
  const batch = await make("task", "曾有批次")
  await req("POST", "/tasks/" + batch.id + "/batches", { title: "辅助", required: false }, 201)
  db.exec("UPDATE task_work_streams SET cancelled_at='2026-01-01' WHERE kind='batch'")
  const sent = await make("task", "已解绑")
  db.prepare(`INSERT INTO t3_thread_links(id,stream_id,dispatch_code,detached_at)
    VALUES('link',?,'sent','2026-01-01')`).run(sent.streamId)
  const before = snapshot(db)
  for (const [n, reason] of [[task, /推进/], [batch, /批次/], [sent, /派发/]] as const)
    assert.match((await convert(n, "requirement", 409)).error.message, reason)
  assert.deepEqual(snapshot(db), before)
})
