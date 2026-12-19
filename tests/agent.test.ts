import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { rmSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { it } from "node:test"
import { agentTools } from "../apps/server/src/agent-tools"
import { openDatabase, root, withTransaction } from "../apps/server/src/db"
import { context } from "../apps/server/src/domain/model"
import { createNode } from "../apps/server/src/domain/nodes"
import { createApp } from "../apps/server/src/routes/app"
import { setup, snapshot, temp } from "./support"

const serverRequire = createRequire(join(root, "apps/server/package.json"))
const { Client } = serverRequire("@modelcontextprotocol/sdk/client/index.js")
const { StdioClientTransport } = serverRequire("@modelcontextprotocol/sdk/client/stdio.js")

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
  const task = withTransaction(db, () => createNode(context(db), { nodeKind: "task", title: "回报演练" }))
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
  const call = (name: string, input: unknown) => client.callTool({ name, arguments: input })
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
  assert.equal(board.tasks[0].globalBoardColumnId, "global_plan")
  assert.equal(board.tasks[0].t3Summary, report.summary)
  const cli = spawnSync(process.execPath, [...args, "stage", "report", "-"], {
    env, cwd: root, input: JSON.stringify(report), encoding: "utf8",
  })
  assert.equal(cli.status, 0, cli.stderr)
  assert.equal(JSON.parse(cli.stdout).duplicate, true)
  const details = await call("remy_get_node", { nodeId: task.id })
  const data = JSON.parse(details.content[0].text)
  assert.equal(data.history.length, 2)
  assert.deepEqual(data.history[1].evidence, report.evidence)
  assert.equal(data.streams[0].stageRevision, 2)
  const saved = snapshot(db)
  for (const input of [{ actorKind: "human" }, { toStage: "completed" }, { summary: "错误重放" }]) {
    assert.ok((await call("remy_report_stage", { ...report, ...input })).isError)
  }
  assert.ok((await call("remy_accept", { taskId: task.id })).isError)
  assert.deepEqual(snapshot(db), saved)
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
  assert.throws(() => invoke("remy_move_task", { ...move, action: "accept" }))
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
  assert.deepEqual(invoke("remy_list_cryo_nodes", { level: "dry" }), read)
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
