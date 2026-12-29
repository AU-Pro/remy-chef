import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { spawnSync } from "node:child_process"
import { rmSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { it } from "node:test"
import { agentError, agentTools } from "../apps/server/src/agent-tools"
import { openDatabase, root, withTransaction } from "../apps/server/src/db"
import { context, Problem } from "../apps/server/src/domain/model"
import { createNode } from "../apps/server/src/domain/nodes"
import { createApp } from "../apps/server/src/routes/app"
import { fileSetup, png, setup, snapshot, temp } from "./support"

const serverRequire = createRequire(join(root, "apps/server/package.json"))
const { Client } = serverRequire("@modelcontextprotocol/sdk/client/index.js")
const { StdioClientTransport } = serverRequire("@modelcontextprotocol/sdk/client/stdio.js")

function assertNoTargetVersion(value: unknown) {
  assert.doesNotMatch(JSON.stringify(value), /targetVersion|private-version-/)
}

it("MCP 和 CLI 跨进程共享阶段回执，工作台可检测变更，人工操作没有工具入口", async (t) => {
  const dir = temp()
  const path = join(dir, "agent.sqlite")
  const db = openDatabase(path)
  const app = createApp(db)
  const args = ["--disable-warning=ExperimentalWarning", "--import", "tsx", "apps/server/src/agent.ts"]
  const env = { ...process.env, REMY_DB_PATH: path }
  const client = new Client({ name: "remy-smoke", version: "1" })
  t.after(async () => {
    await client.close()
    db.close()
    rmSync(dir, { recursive: true })
  })
  const task = withTransaction(db, () => createNode(context(db), {
    nodeKind: "task", title: "回报演练", targetVersion: "private-version-mcp-task",
  }))
  const read = async (url: string) => {
    const response = await app.request("http://127.0.0.1/api/" + url, { headers: { host: "127.0.0.1" } })
    assert.equal(response.status, 200)
    return response.json() as Promise<any>
  }
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [...args, "mcp"], env, cwd: root,
  }))
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map((tool: { name: string }) => tool.name).sort(), [
    "remy_get_node", "remy_list_board_columns", "remy_list_cryo_nodes", "remy_list_nodes",
    "remy_list_projects", "remy_list_sync_gaps", "remy_manage_board_columns", "remy_move_task",
    "remy_record_reminder", "remy_report_stage", "remy_suggest_merge",
  ])
  const call = async (name: string, input: unknown) => {
    const response = await client.callTool({ name, arguments: input })
    assertNoTargetVersion(response)
    return response
  }
  const before = await read("changes")
  const report = {
    taskId: task.id, streamId: task.streamId, roundNo: 1, expectedStageRevision: 1,
    eventId: "clarified", toStage: "plan", summary: "已澄清", evidence: { files: ["plan.md"] },
  }
  const result = await call("remy_report_stage", report)
  assert.ok(!result.isError, result.content[0].text)
  assert.equal(JSON.parse(result.content[0].text).stageRevision, 2)
  assert.notEqual((await read("changes")).external, before.external)
  const board = await read("board?track=global&filter=all")
  assert.equal(board.tasks[0].targetVersion, task.targetVersion)
  assert.equal(board.tasks[0].globalBoardColumnId, "global_plan")
  assert.equal(board.tasks[0].t3Summary, report.summary)
  const cli = spawnSync(process.execPath, [...args, "stage", "report", "-"], {
    env, cwd: root, input: JSON.stringify(report), encoding: "utf8",
  })
  assert.equal(cli.status, 0, cli.stderr)
  assertNoTargetVersion(cli.stdout)
  assert.equal(JSON.parse(cli.stdout).duplicate, true)
  const details = await call("remy_get_node", { nodeId: task.id })
  const data = JSON.parse(details.content[0].text)
  assert.equal(data.node.bodyRevision, 1)
  assert.equal(data.history.length, 2)
  assert.deepEqual(data.history[1].evidence, report.evidence)
  assert.equal(data.streams[0].stageRevision, 2)
  const stale = await call("remy_move_task", {
    view: { track: "global", filter: "all" }, taskId: task.id, expectedStageRevision: 1,
    fromColumnId: "global_plan", toColumnId: "global_plan",
  })
  assert.ok(stale.isError)
  const failure = JSON.parse(stale.content[0].text)
  assert.equal(failure.code, "revision_conflict")
  assert.deepEqual([failure.details.stageRevision, failure.details.bodyRevision], [2, 1])
  const saved = snapshot(db)
  for (const input of [{ actorKind: "human" }, { toStage: "completed" }, { summary: "错误重放" }]) {
    assert.ok((await call("remy_report_stage", { ...report, ...input })).isError)
  }
  assert.ok((await call("remy_accept", { taskId: task.id })).isError)
  assert.deepEqual(snapshot(db), saved)
})

it("Agent 的列表、上下游、执行流程、移动和嵌套冲突均隐藏演进版本，HTTP 保留原值", async (t) => {
  const { db, req } = setup(t)
  const invoke = (name: string, input = {}) => {
    const result = agentTools.find((tool) => tool.name === name)!.cli(db, input)
    assertNoTargetVersion(result)
    return result as any
  }
  const project = await req("POST", "/projects", { name: "版本隔离" }, 201)
  const [idea, proposal] = await Promise.all(["idea", "proposal"].map((nodeKind) =>
    req("POST", "/nodes", {
      nodeKind, title: nodeKind, projectId: project.id, targetVersion: "private-version-" + nodeKind,
    }, 201)))
  const sourceIds = [idea.id, proposal.id]
  invoke("remy_list_projects")
  invoke("remy_list_board_columns")
  invoke("remy_list_sync_gaps")
  invoke("remy_record_reminder", { nodeId: idea.id, summary: "提醒" })
  invoke("remy_suggest_merge", { nodeIds: sourceIds, summary: "合并建议" })
  assert.equal(invoke("remy_list_cryo_nodes").nodes.length, 2)
  const group = await req("POST", "/evolution/merge", { sourceIds, title: "需求" }, 201)
  const child = await req("POST", "/requirements/" + group.id + "/tasks", { title: "任务" }, 201)
  const parent = await req("PATCH", "/nodes/" + group.id, { targetVersion: "private-version-requirement" })
  const task = await req("PATCH", "/nodes/" + child.id, {
    targetVersion: "private-version-task", cardColor: "plum", cardWash: "fade",
    expectedBodyRevision: 1, bodyMd: "第二版正文",
  })
  const listed = invoke("remy_list_nodes")
  assert.equal(listed.length, 4)
  assert.ok(listed.every((item: object) => !("bodyMd" in item)))
  const requirement = invoke("remy_get_node", { nodeId: parent.id })
  assert.deepEqual(requirement.sources.map((item: { id: string }) => item.id), sourceIds)
  assert.equal(requirement.children[0].id, task.id)
  const detail = invoke("remy_get_node", { nodeId: task.id })
  assert.equal(detail.process.parent.id, parent.id)
  assert.deepEqual(detail.process.sources.map((item: { id: string }) => item.id), sourceIds)
  const cryo = invoke("remy_list_cryo_nodes").nodes
  assert.equal(cryo.length, 2)
  assert.equal(cryo.find((item: { id: string }) => item.id === task.id).cardWash, "fade")
  const column = invoke("remy_manage_board_columns", {
    change: { action: "create", scope: "global", name: "临时列" },
  })
  const move = {
    view: { track: "global", filter: "all" }, taskId: task.id,
    fromColumnId: task.globalBoardColumnId, toColumnId: column.id, expectedStageRevision: 1,
  }
  const moved = invoke("remy_move_task", move)
  for (const item of [detail.node, detail.process.node, requirement.children[0], moved]) {
    assert.deepEqual([item.stageRevision, item.bodyRevision, item.cardColor, item.cardWash], [1, 2, "plum", "fade"])
  }
  assert.throws(() => invoke("remy_move_task", { ...move, expectedStageRevision: 2 }), (error) => {
    const failure = agentError(error)
    assertNoTargetVersion(failure)
    assert.equal(failure.code, "revision_conflict")
    assert.deepEqual(failure.details, moved)
    return true
  })
  const http = await req("GET", "/nodes/" + parent.id)
  assert.deepEqual([http.node, ...http.sources, ...http.children].map((item) => item.targetVersion),
    [parent.targetVersion, idea.targetVersion, proposal.targetVersion, task.targetVersion])
  const nested = agentError(new Problem(409, "conflict", "冲突", { records: [http] }))
  assertNoTargetVersion(nested)
  const { media, ...fields } = requirement
  assert.deepEqual(nested.details, { records: [{ ...fields, children: [moved] }] })
})

it("Agent 看板操作记入日志，不能借移动卡片越过阶段回报和人工验收", async (t) => {
  const { db, make, req } = setup(t)
  const task = await make("task", "只调整位置")
  const invoke = (name: string, input: unknown) => agentTools.find((tool) => tool.name === name)!.cli(db, input)
  const manage = (change: unknown) => invoke("remy_manage_board_columns", { change })
  const { id } = manage({ action: "create", scope: "global", name: "临时收件箱" }) as { id: string }
  manage({ action: "update", columnId: id, name: "备忘" })
  const move = {
    view: { track: "global", filter: "all" }, taskId: task.id,
    fromColumnId: task.globalBoardColumnId, toColumnId: id, expectedStageRevision: 1,
  }
  for (const toColumnId of ["global_plan", "global_done"])
    assert.throws(() => invoke("remy_move_task", { ...move, toColumnId }))
  for (const action of ["accept", "complete"])
    assert.throws(() => invoke("remy_move_task", { ...move, toColumnId: "global_done", action }))
  invoke("remy_move_task", move)
  const after = await req("GET", "/nodes/" + task.id)
  assert.equal(after.node.stage, "clarify")
  assert.equal(after.node.globalBoardColumnId, id)
  assert.throws(() => manage({ action: "delete", columnId: id }))
  manage({ action: "delete", columnId: id, replacementColumnId: task.globalBoardColumnId })
  assert.equal(db.prepare("SELECT count(*) n FROM activity_events WHERE actor_kind='agent' AND type LIKE 'board.%'").get()?.n, 4)
})

it("巡检工具与冷冻侧栏共用筛选规则，只建议合并，用户仍能自主决定", async (t) => {
  const { db, make, req } = setup(t)
  const a = await make("idea", "议题")
  const b = await make("proposal", "提案")
  const invoke = (name: string, input: unknown) => agentTools.find((tool) => tool.name === name)!.cli(db, input)
  invoke("remy_record_reminder", { nodeId: a.id, summary: "下周确认" })
  invoke("remy_suggest_merge", { nodeIds: [a.id, b.id], summary: "同一主题" })
  const read = await req("GET", "/cryo?level=dry")
  const nodes = read.nodes.map(({ targetVersion, ...node }: { targetVersion: string | null }) => node)
  assert.deepEqual(invoke("remy_list_cryo_nodes", { level: "dry" }), { ...read, nodes })
  assert.equal(read.suggestions.length, 1)
  assert.equal(read.nodes.find((n: { id: string }) => n.id === a.id).reminder, "下周确认")
  assert.equal(db.prepare("SELECT count(*) n FROM nodes WHERE status='open'").get()?.n, 2)
  assert.equal(db.prepare("SELECT count(*) n FROM node_edges").get()?.n, 0)
})

it("回报点亮源头与需求，视觉连线不传播，必需批次约束也适用于拖动和全局进度", async (t) => {
  const { db, req, make } = setup(t)
  const one = await make("idea", "一")
  const two = await make("proposal", "二")
  const ref = await make("note", "参考")
  const group = await req("POST", "/evolution/merge", { sourceIds: [one.id, two.id], title: "需求" }, 201)
  const task = await req("POST", "/requirements/" + group.id + "/tasks", { title: "执行" }, 201)
  await req("POST", "/edges", { sourceNodeId: ref.id, targetNodeId: task.id }, 201)
  await req("POST", "/tasks/" + task.id + "/batches", { title: "必需批次" }, 201)
  const before = snapshot(db)
  await req("POST", "/board/moves", {
    taskId: task.id, fromColumnId: task.globalBoardColumnId, toColumnId: "global_plan",
    view: { track: "global", filter: "all" }, expectedStageRevision: 1,
  }, 409)
  assert.deepEqual(snapshot(db), before)
  const report = agentTools.find((tool) => tool.name === "remy_report_stage")!
  report.cli(db, {
    taskId: task.id, streamId: task.streamId, eventId: "main", toStage: "plan",
    roundNo: 1, expectedStageRevision: 1, summary: "主线已澄清",
  })
  assert.equal((await req("GET", "/pipeline")).progress, 1 / 8)
  const batch = (await req("GET", "/tasks/" + task.id + "/t3")).streams[1]
  report.cli(db, {
    taskId: task.id, streamId: batch.id, eventId: "batch", toStage: "plan",
    roundNo: 1, expectedStageRevision: 1, summary: "批次已澄清",
  })
  assert.equal((await req("GET", "/pipeline")).progress, 2 / 8)
  const { nodes } = await req("GET", "/canvas?space=none")
  const downstream = (id: string) => nodes.find((item: { id: string }) => item.id === id).downstreamStage
  for (const item of [one, two, group]) assert.equal(downstream(item.id), "plan")
  assert.equal(downstream(ref.id), undefined)
})

it("Agent 项目与任务只公开校验后的主控，损坏配置和凭据不外泄", async (t) => {
  const { req, make, db } = setup(t)
  const engine = { providerInstanceId: "test", model: "m", options: [], workflowMode: "inherit" }
  const p = await req("POST", "/projects", { name: "主控", defaultT3Engine: engine }, 201)
  const task = await make("task", "主控", p.id)
  db.prepare(`INSERT INTO t3_thread_links(id,stream_id,dispatch_code,is_stage_writer,dispatch_engine_json)
    VALUES('test',?,'test',1,?)`).run(task.streamId, JSON.stringify(engine))
  const read = () => {
    const call = (name: string, args = {}) => agentTools.find((tool) => tool.name === name)!.cli(db, args) as any
    const projects = call("remy_list_projects")
    const detail = call("remy_get_node", { nodeId: task.id })
    assert.doesNotMatch(JSON.stringify([projects, detail]), /engine_json|EngineJson|test-secret/i)
    return [projects[0].defaultT3Engine, detail.links[0].dispatchEngine]
  }
  assert.deepEqual(read(), [engine, engine])
  const unsafe = JSON.stringify({ ...engine, options: [{ id: "secret", value: "test-secret" }] })
  db.prepare("UPDATE projects SET default_t3_engine_json=?").run(unsafe)
  db.prepare("UPDATE t3_thread_links SET dispatch_engine_json=?").run(unsafe)
  assert.deepEqual(read(), [null, null])
})

it("CLI 与 MCP 的五种节点详情解析本机图片，列表和 HTTP 详情不暴露路径", async (t) => {
  const { c, dbPath, mediaDir, upload, req } = fileSetup(t)
  const { url } = await (await upload(png)).json()
  const missing = "/api/media/" + randomUUID()
  const image = join(mediaDir, url.slice(-36) + ".png")
  const bodyMd = "![](" + url + ")\n![缺失][x]\n\n[x]: " + missing
  const media = [{ url, path: image }, { url: missing, path: null }]
  const args = ["--disable-warning=ExperimentalWarning", "--import", "tsx", "apps/server/src/agent.ts"]
  const env = { ...process.env, REMY_DB_PATH: dbPath }
  const client = new Client({ name: "remy-media", version: "1" })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [...args, "mcp"], env, cwd: root }))
  const cli = (action: string, input: object) => {
    const result = spawnSync(process.execPath, [...args, "nodes", action, JSON.stringify(input)], {
      env, cwd: root, encoding: "utf8",
    })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const mcp = async (name: string, input: object) => {
    const result = await client.callTool({ name, arguments: input })
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  try {
    for (const nodeKind of ["idea", "proposal", "requirement", "task", "note"] as const) {
      const { id } = createNode(c, { nodeKind, title: nodeKind, bodyMd })
      const input = { nodeId: id }
      assert.deepEqual(cli("show", input).media, media)
      assert.deepEqual((await mcp("remy_get_node", input)).media, media)
      const detail = await req("GET", "/nodes/" + id)
      assert.ok(!("media" in detail))
      assert.ok(!JSON.stringify(detail).includes(mediaDir))
    }
    for (const list of [cli("list", {}), await mcp("remy_list_nodes", {})]) {
      assert.equal(list.length, 5)
      assert.ok(!JSON.stringify(list).includes(mediaDir))
      for (const item of list) assert.ok(!("media" in item))
    }
  } finally {
    await client.close()
  }
})
