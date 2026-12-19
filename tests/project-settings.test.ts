import assert from "node:assert/strict"
import { it } from "node:test"
import { Project, type WorkNode } from "../packages/shared/src"
import { agentTools } from "../apps/server/src/agent-tools"
import { setup, snapshot } from "./support"

it("仅名称必填，可先建项目再补充说明和路径，切换目录清理旧 ID", async (t) => {
  const { req } = setup(t)
  await req("POST", "/projects", { name: "  " }, 422)
  await req("POST", "/projects", { name: "无效路径", localPath: "relative/path" }, 422)
  const created = Project.parse(await req("POST", "/projects", { name: " 临时空间 " }, 201))
  assert.equal(created.name, "临时空间")
  assert.equal(created.kind, "workstream")
  assert.equal(created.description, null)
  assert.equal(created.localPath, null)
  const endpoint = "/projects/" + created.id
  await req("PATCH", endpoint, {
    description: " 项目说明 ", localPath: "/tmp/original", t3ProjectId: "old", t3EnvironmentId: "env",
  })
  const [saved] = await req("GET", "/projects")
  assert.equal(saved.description, "项目说明")
  assert.equal(saved.t3ProjectId, "old")
  assert.equal((await req("PATCH", endpoint, { localPath: "/tmp/original" })).t3ProjectId, "old")
  const changed = await req("PATCH", endpoint, { localPath: "/tmp/new" })
  assert.equal(changed.t3ProjectId, null)
  assert.equal(changed.description, "项目说明")
  const cleared = await req("PATCH", endpoint, { description: "", localPath: "", t3EnvironmentId: "" })
  assert.equal(cleared.description, null)
  assert.equal(cleared.localPath, null)
  assert.equal(cleared.t3EnvironmentId, null)
})

it("目录选择器沿用本机来源校验，拒绝外站或附加脚本参数", async (t) => {
  const { app, req } = setup(t)
  const path = "/projects/pick-directory"
  for (const origin of ["https://untrusted.example", ""]) {
    const res = await app.request("http://127.0.0.1/api" + path, {
      method: "POST", headers: { host: "127.0.0.1", origin }, body: "{}",
    })
    assert.equal(res.status, 403)
  }
  await req("POST", path, { script: "unexpected" }, 422)
  if (process.platform !== "darwin") await req("POST", path, {}, 422)
})

it("删除只改项目状态，隐藏全部关联数据并阻止旧链接或按 ID 修改，原样恢复", async (t) => {
  const { app, db, req, make } = setup(t)
  const project = await req("POST", "/projects", { name: "研发", t3ProjectId: "keep" }, 201)
  const other = await req("POST", "/projects", { name: "同事" }, 201)
  const id = project.id
  const endpoint = "/projects/" + id
  const task = await make("task", "原任务", id)
  const archived = await make("task", "已归档", id)
  await req("DELETE", "/nodes/" + archived.id)
  const note = await make("idea", "冷藏议题", id)
  await req("POST", "/evolution/freeze", { nodeIds: [note.id] })
  const edge = await req("POST", "/edges", { sourceNodeId: note.id, targetNodeId: task.id }, 201)
  const frame = await req("POST", "/frames", {
    projectId: id, title: "原框", x: 10, y: 10, width: 300, height: 200,
  }, 201)
  await req("PATCH", "/canvas/layout", { space: id, frames: [], nodes: [
    { id: task.id, expectedLayoutRevision: 1, x: 20, y: 25, frameId: frame.id },
  ] })
  const draft = await req("POST", "/drafts", { projectId: id, title: "备忘" }, 201)
  const outsideDraft = await req("POST", "/drafts", { projectId: other.id, title: "保留" }, 201)
  await make("task", "其他项目", other.id)
  await make("task", "无项目")
  const board = "/board?track=global&filter=all"
  const impact = await req("GET", endpoint + "/impact")
  assert.deepEqual(impact, { id, name: "研发", nodeCount: 2, draftCount: 1, archivedAt: null })
  const canvas = await req("GET", "/canvas?space=" + id)
  const original = await req("GET", board)
  for (const [method, suffix] of [["DELETE", ""], ["POST", "/restore"]]) {
    const res = await app.request("http://127.0.0.1/api" + endpoint + suffix, {
      method, headers: { host: "127.0.0.1", origin: "https://other.example" },
    })
    assert.equal(res.status, 403)
  }
  await req("DELETE", endpoint, { force: true }, 422)
  await req("POST", endpoint + "/restore", {}, 404)
  const { projects, ...contents } = snapshot(db)
  await req("DELETE", endpoint)
  const deleted = snapshot(db)
  assert.deepEqual({ ...deleted, projects }, { ...contents, projects })
  const [hidden] = await req("GET", "/projects/archived")
  assert.ok(hidden.archivedAt)
  assert.deepEqual({ ...hidden, archivedAt: null }, impact)
  assert.deepEqual(await req("GET", "/projects"), [other])
  const visible = await req("GET", board)
  assert.deepEqual(visible.tasks.map((n: WorkNode) => n.title), ["其他项目", "无项目"])
  assert.equal(visible.columns[0].activeCount, 2)
  assert.equal(visible.columns[0].archivedCount, 0)
  const pipeline = await req("GET", "/pipeline")
  assert.equal(pipeline.projects, 1)
  assert.equal(pipeline.tasks.total, 2)
  assert.equal(pipeline.topics.snoozed, 0)
  assert.equal((await req("GET", "/cryo")).nodes.length, 2)
  assert.deepEqual(await req("GET", "/drafts?status=all"), [outsideDraft])
  assert.equal((agentTools.find((tool) => tool.name === "remy_list_nodes")!.cli(db, {}) as WorkNode[]).length, 2)
  for (const path of [
    endpoint + "/impact", "/canvas?space=" + id, "/pipeline?space=" + id,
    "/board?track=global&filter=" + id, "/drafts/" + draft.id, "/nodes/" + task.id,
    "/tasks/" + task.id + "/process", "/tasks/" + task.id + "/t3", "/tasks/" + task.id + "/t3/preview",
  ]) await req("GET", path, undefined, 404)
  for (const path of [endpoint, "/drafts/" + draft.id, "/nodes/" + task.id, "/frames/" + frame.id, "/edges/" + edge.id])
    await req("DELETE", path, {}, 404)
  await req("PATCH", endpoint, { name: "意外修改" }, 404)
  await req("PATCH", "/nodes/" + task.id, { urgency: 2 }, 404)
  await req("PATCH", "/frames/" + frame.id, { title: "改名" }, 404)
  await req("PATCH", "/drafts/" + draft.id, { projectId: null }, 404)
  await req("PATCH", "/drafts/" + outsideDraft.id, { projectId: id }, 404)
  await req("POST", "/streams/" + task.streamId + "/stage", { action: "advance", expectedStageRevision: 1 }, 404)
  await req("POST", "/nodes", { nodeKind: "idea", projectId: id, title: "新卡" }, 404)
  assert.deepEqual(snapshot(db), deleted)
  assert.equal((await req("POST", endpoint + "/restore")).id, id)
  assert.deepEqual(await req("GET", "/projects/archived"), [])
  assert.deepEqual(await req("GET", "/canvas?space=" + id), canvas)
  assert.deepEqual(await req("GET", board), original)
  assert.deepEqual(await req("GET", "/drafts/" + draft.id), draft)
})

it("删除期间全局列可移除，恢复后保留自定义模板且全局卡片仍有合法列", async (t) => {
  const { req, db, make } = setup(t)
  const { id } = await req("POST", "/projects", { name: "自定义" }, 201)
  const endpoint = "/projects/" + id
  await req("PUT", endpoint + "/board-mode", { mode: "custom" })
  const task = await make("task", "保留", id)
  await req("DELETE", endpoint)
  await req("PATCH", "/board/columns/" + task.boardColumnId, { name: "禁止" }, 404)
  const moved = await req("DELETE", "/board/columns/global_inbox")
  assert.equal(moved.active, 0)
  await req("POST", endpoint + "/restore")
  const restored = (await req("GET", "/board?track=project&filter=" + id)).tasks[0]
  assert.equal(restored.boardColumnId, task.boardColumnId)
  assert.equal(restored.globalBoardColumnId, moved.replacementColumnId)
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
})

it("删除期间在相同泳道新增任务，恢复后的全局顺序没有重复位置", async (t) => {
  const { req, make } = setup(t)
  const { id } = await req("POST", "/projects", { name: "临时收起" }, 201)
  await make("task", "原卡", id)
  await req("DELETE", "/projects/" + id)
  await make("task", "后来新增")
  await req("POST", "/projects/" + id + "/restore")
  const { tasks } = await req("GET", "/board?track=global&filter=all")
  assert.deepEqual(tasks.map((task: WorkNode) => task.globalBoardPosition), [0, 1])
})

it("已删除项目数量相同但成员变化时，其他标签页能从变更接口获知", async (t) => {
  const { req } = setup(t)
  const a = await req("POST", "/projects", { name: "甲" }, 201)
  const b = await req("POST", "/projects", { name: "乙" }, 201)
  await req("DELETE", "/projects/" + a.id)
  const before = await req("GET", "/changes")
  await req("POST", "/projects/" + a.id + "/restore")
  await req("DELETE", "/projects/" + b.id)
  assert.notDeepEqual(await req("GET", "/changes"), before)
})

it("清理和重载示例跳过已删除项目，恢复时保留编辑过的原卡和模板", async (t) => {
  const { req, db } = setup(t, true)
  const space = "seed_project_1"
  await req("PUT", "/projects/" + space + "/board-mode", { mode: "custom" })
  await req("PATCH", "/nodes/seed_node_1", { title: "人工调整", expectedBodyRevision: 1 })
  const canvas = await req("GET", "/canvas?space=" + space)
  const draft = await req("GET", "/drafts/seed_draft_1")
  await req("DELETE", "/projects/" + space)
  for (const action of ["clear", "reload"]) {
    await req("POST", "/seed/" + action)
    assert.equal((await req("GET", "/projects/archived"))[0].id, space)
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
  }
  await req("POST", "/projects/" + space + "/restore")
  assert.deepEqual(await req("GET", "/canvas?space=" + space), canvas)
  assert.deepEqual(await req("GET", "/drafts/seed_draft_1"), draft)
})
