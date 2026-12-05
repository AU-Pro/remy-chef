import assert from "node:assert/strict"
import { it } from "node:test"
import { Board, Canvas, Pipeline } from "../packages/shared/src"
import { setup } from "./support"

it("看板返回需求与合并来源血缘，包含归档来源和快捷 Task", async (t) => {
  const { req } = setup(t, true)
  const [ugc] = await req("GET", "/projects")
  const canvas = Canvas.parse(await req("GET", "/canvas?space=" + ugc.id))
  const requirement = canvas.nodes.find((n) => n.nodeKind === "requirement")!
  const firstSource = canvas.nodes.find((n) => n.title === "整理高频开场")!
  const otherSource = canvas.nodes.find((n) => n.title === "从读者评论里找选题")!
  const quick = await req("POST", "/evolution/quick-task", { sourceId: otherSource.id, title: "快捷 Task" }, 201)
  await req("DELETE", "/nodes/" + firstSource.id)
  await req("DELETE", "/nodes/" + requirement.id)
  const board = Board.parse(await req("GET", "/board?track=global&filter=all"))
  for (const task of canvas.nodes.filter((n) => n.nodeKind === "task"))
    assert.deepEqual(board.lineage[task.id], {
      requirement: { id: requirement.id, title: requirement.title, nodeKind: "requirement", archived: true, stage: null },
      origin: { id: firstSource.id, title: firstSource.title, nodeKind: "proposal", archived: true, stage: null },
      sourceCount: 2,
    })
  assert.deepEqual(board.lineage[quick.id], {
    requirement: null,
    origin: { id: otherSource.id, title: otherSource.title, nodeKind: "proposal", archived: false, stage: null },
    sourceCount: 1,
  })
  const standalone = board.tasks.find((n) => n.projectId === null)!
  assert.deepEqual(board.lineage[standalone.id], { requirement: null, origin: null, sourceCount: 0 })
})

it("画布统计每条需求的活动子 Task 和完成率", async (t) => {
  const { req, make } = setup(t, true)
  const [ugc] = await req("GET", "/projects")
  const read = async () => Canvas.parse(await req("GET", "/canvas?space=" + ugc.id))
  const original = await read()
  const requirement = original.nodes.find((n) => n.nodeKind === "requirement")!
  const task = original.nodes.find((n) => n.stage === "human_accept")!
  const empty = await make("requirement", "暂无子任务", ugc.id)
  await req("POST", "/streams/" + task.streamId + "/stage", { action: "accept", expectedStageRevision: task.stageRevision })
  assert.deepEqual((await read()).progress, {
    [requirement.id]: { total: 2, completed: 1, ratio: 0.5 },
    [empty.id]: { total: 0, completed: 0, ratio: 0 },
  })
  await req("DELETE", "/nodes/" + task.id)
  assert.deepEqual((await read()).progress[requirement.id], { total: 1, completed: 0, ratio: 0 })
  assert.deepEqual((await req("GET", "/canvas?space=none")).progress, {})
})

it("流水线按 all、none 或具体项目过滤，并按 Task 阶段计算进度", async (t) => {
  const { req, make } = setup(t, true)
  const [ugc, koc] = await req("GET", "/projects")
  const ugcCanvas = Canvas.parse(await req("GET", "/canvas?space=" + ugc.id))
  const finished = ugcCanvas.nodes.find((n) => n.stage === "human_accept")!
  const topic = ugcCanvas.nodes.find((n) => n.nodeKind === "proposal" && n.status === "open")!
  await req("POST", "/streams/" + finished.streamId + "/stage", { action: "accept", expectedStageRevision: finished.stageRevision })
  await req("POST", "/evolution/freeze", { nodeIds: [topic.id] })
  const kocCanvas = Canvas.parse(await req("GET", "/canvas?space=" + koc.id))
  const archived = kocCanvas.nodes.find((n) => n.nodeKind === "proposal")!
  await req("DELETE", "/nodes/" + archived.id)
  await make("note", "便签不计入流水线")

  const requirement = await make("requirement", "已完成需求")
  const task = await req("POST", "/requirements/" + requirement.id + "/tasks", { title: "已完成 Task" }, 201)
  for (let i = 1; i <= 7; i++)
    await req("POST", "/streams/" + task.streamId + "/stage", {
      action: i === 7 ? "accept" : "advance", expectedStageRevision: i,
    })
  await req("POST", "/requirements/" + requirement.id + "/complete")

  const read = async (space?: string) => Pipeline.parse(await req("GET", "/pipeline" + (space ? "?space=" + space : "")))
  assert.deepEqual(await read(), {
    space: "all", projects: 2, topics: { open: 2, merged: 2, snoozed: 1 },
    requirements: { open: 1, completed: 1 }, tasks: { active: 3, completed: 2, total: 5 },
    progress: 24 / 40,
  })
  assert.deepEqual(await read("all"), await read())
  assert.deepEqual(await read("none"), {
    space: "none", projects: 0, topics: { open: 1, merged: 0, snoozed: 0 },
    requirements: { open: 0, completed: 1 }, tasks: { active: 1, completed: 1, total: 2 },
    progress: 9 / 16,
  })
  assert.deepEqual(await read(ugc.id), {
    space: ugc.id, projects: 1, topics: { open: 1, merged: 2, snoozed: 1 },
    requirements: { open: 1, completed: 0 }, tasks: { active: 1, completed: 1, total: 2 },
    progress: 12 / 16,
  })
  assert.deepEqual((await read(koc.id)).topics, { open: 0, merged: 0, snoozed: 0 })
  const empty = await req("POST", "/projects", { name: "空项目" }, 201)
  assert.equal((await read(empty.id)).progress, 0)
  await req("GET", "/pipeline?space=unknown", undefined, 404)
})
