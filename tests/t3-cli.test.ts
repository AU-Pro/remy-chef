import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { it, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import {
  DEFAULT_T3_ENGINE, matchT3EnginePreset, normalizeT3Engine, t3EngineShortLabel, TaskExecution,
  T3_ENGINE_PRESETS, WORKFLOW_MODE_DIRECTIVES, type HandoffPreview, type T3Engine,
} from "../packages/shared/src"
import { openDatabase, withTransaction } from "../apps/server/src/db"
import { context, event, node, recordEdge } from "../apps/server/src/domain/model"
import { saveProject } from "../apps/server/src/domain/layout"
import { createNode, derive, freeze, merge, split, updateNode } from "../apps/server/src/domain/nodes"
import { transition } from "../apps/server/src/domain/stages"
import { T3Error, threadEnvironment } from "../apps/server/src/domain/t3-cli"
import { createBatch, listSyncGaps, readStreamEngine, taskExecution } from "../apps/server/src/domain/t3"
import { createApp } from "../apps/server/src/routes/app"
import { startT3Sync } from "../apps/server/src/routes/t3"
import { agentTools } from "../apps/server/src/agent-tools"
import { snapshot, temp } from "./support"

// All T3 operations run against this subprocess. A timeout may happen
// after creation, before creation, or while the project list is unavailable.
const fixture = `#!${process.execPath}
const { readFileSync, writeFileSync, appendFileSync, existsSync } = require("node:fs")
const args = process.argv.slice(2)
const control = JSON.parse(readFileSync(__dirname + "/control.json", "utf8"))
if (args[1] === "start" && control.earlyError) {
  process.stderr.write(control.earlyError)
  process.exit(1)
}
const input = readFileSync(0, "utf8")
const file = __dirname + "/thread.json"
const option = name => args[args.indexOf(name) + 1]
appendFileSync(__dirname + "/calls", JSON.stringify({ args, input }) + "\\n")
if (args[0] !== "thread" || !args.includes("--json") || control.offline) process.exit(1)
const operation = args[1]
if (control.edit && operation === control.edit.command) {
  const db = new (require("node:sqlite").DatabaseSync)(control.edit.path)
  db.exec(control.edit.sql)
  db.close()
}
if (operation === "configure") {
  if (control.slow) setTimeout(() => process.exit(1), 20000)
  else console.log(JSON.stringify(control.config))
} else if (operation === "start") {
  if (control.stderr) {
    process.stderr.write(control.stderr)
    process.exit(1)
  }
  if (control.invalidJson) {
    console.log("bad json")
    process.exit(0)
  }
  if (option("--worktree") === control.invalidBase) process.exit(1)
  const thread = {
    threadId: control.threadId || "thread-1", projectId: "project-1", title: option("--title"),
    branch: option("--branch"), worktreePath: "/tmp/isolated workspace",
    link: "https://app.t3.codes/threads/env-1/" + (control.threadId || "thread-1"),
  }
  if (!control.noThread) writeFileSync(file, JSON.stringify(thread))
  if (control.timeout) setTimeout(() => process.exit(1), 20000)
  else console.log(JSON.stringify({ threadId: thread.threadId }))
} else if (operation === "list") {
  if (control.editOnList) {
    const db = new (require("node:sqlite").DatabaseSync)(control.editOnList)
    db.prepare("UPDATE projects SET t3_project_id='replaced'").run()
    db.close()
  }
  if (control.listError && (!control.timeout || existsSync(file))) process.exit(1)
  const list = existsSync(file) ? [JSON.parse(readFileSync(file, "utf8"))] : []
  if (control.lateThread) {
    const marker = __dirname + "/first-lookup"
    if (existsSync(marker)) list.push(control.lateThread)
    else writeFileSync(marker, "1")
  }
  if (control.ambiguous) list.push({ ...list[0], threadId: "thread-2" })
  if (control.omitTitle) delete list[0].title
  console.log(JSON.stringify(list))
} else if (operation === "show") {
  if (args.at(-1) !== (control.threadId || "thread-1") || option("--messages") !== "0") process.exit(1)
  const thread = JSON.parse(readFileSync(file, "utf8"))
  console.log(JSON.stringify({ thread: {
    ...thread, status: "running", latestRunId: "run-1", pendingRequestCount: 0, ...control.snapshot,
  }, messages: [], error: null }))
} else if (operation === "send") {
  if (control.timeout) setTimeout(() => process.exit(1), 20000)
  if (control.sendError || args.at(-2) !== "thread-1") process.exit(1)
  if (control.reportOnSend) {
    const report = input.split("\\n").find(line => line.includes(" stage report "))
    require("node:child_process").execFileSync("/bin/sh", ["-c", report])
  }
  console.log(JSON.stringify({ threadId: args.at(-2) }))
} else process.exit(1)
`

function prepare(t: TestContext, projectById = false) {
  const dir = temp()
  const bin = join(dir, "fixture.cjs")
  const database = join(dir, "Remy 的 O'Brien $(false).sqlite")
  const calls = join(dir, "calls")
  const control = (mode: object) => {
    // Keep deliberately stalled commands short, without timing normal process startup at 1s.
    process.env.REMY_T3_TIMEOUT_MS = "timeout" in mode ? "1000" : "5000"
    writeFileSync(join(dir, "control.json"), JSON.stringify(mode))
  }
  const original = {
    bin: process.env.REMY_T3_BIN,
    timeout: process.env.REMY_T3_TIMEOUT_MS,
    home: process.env.T3CODE_HOME,
  }
  writeFileSync(bin, fixture, { mode: 0o755 })
  control({})
  process.env.REMY_T3_BIN = bin
  process.env.T3CODE_HOME = dir
  mkdirSync(join(dir, "userdata"))
  writeFileSync(join(dir, "userdata", "environment-id"), "env-1")
  let db = openDatabase(database)
  let app = createApp(db)
  t.after(() => {
    if (db.isOpen) db.close()
    if (original.bin === undefined) delete process.env.REMY_T3_BIN
    else process.env.REMY_T3_BIN = original.bin
    if (original.timeout === undefined) delete process.env.REMY_T3_TIMEOUT_MS
    else process.env.REMY_T3_TIMEOUT_MS = original.timeout
    if (original.home === undefined) delete process.env.T3CODE_HOME
    else process.env.T3CODE_HOME = original.home
    rmSync(dir, { recursive: true })
  })
  const task = withTransaction(db, () => {
    const c = context(db)
    const p = saveProject(c, {
      name: "演练",
      kind: "code",
      ...(projectById ? { t3ProjectId: "project-1" } : { localPath: dir }),
    })
    return createNode(c, {
      nodeKind: "task",
      projectId: p.id,
      title: "修复 '引号' $HOME",
      bodyMd: "只检查临时工作区",
    })
  })
  async function action(operation: string, body = {}, status = 200, streamId = task.streamId) {
    const response = await app.request(
      "http://127.0.0.1/api/streams/" + streamId + "/" + operation,
      {
        method: "POST",
        headers: { host: "127.0.0.1", origin: "http://127.0.0.1" },
        body: JSON.stringify(body),
      },
    )
    const data = await response.json()
    assert.equal(response.status, status, JSON.stringify(data))
    if (status === 422) assert.equal(data.error.code, "invalid_input")
    return status === 200 ? TaskExecution.parse(data).links.find((link) => link.streamId === streamId) : null
  }
  const records = (operation: string) =>
    existsSync(calls)
      ? (
          readFileSync(calls, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line)) as { args: string[]; input: string }[]
        ).filter((record) => record.args[1] === operation)
      : []
  const reopen = () => {
    db.close()
    db = openDatabase(database)
    app = createApp(db)
    return db
  }
  async function preview(id = task.id, streamId?: string) {
    const path = "/api/tasks/" + id + "/t3/preview" + (streamId ? "?streamId=" + streamId : "")
    const response = await app.request("http://127.0.0.1" + path, { headers: { host: "127.0.0.1" } })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("Cache-Control"), "no-store")
    return await response.json() as HandoffPreview
  }
  async function readEngine(status = 200, id = task.id, streamId = task.streamId) {
    const path = "/api/tasks/" + id + "/streams/" + streamId + "/engine"
    const response = await app.request("http://127.0.0.1" + path, { headers: { host: "127.0.0.1" } })
    assert.equal(response.status, status)
    if (status === 200) assert.equal(response.headers.get("Cache-Control"), "no-store")
    return response.json()
  }
  return { db, task, dir, control, records, action, reopen, preview, readEngine }
}

it("真实 stdin 和参数边界、独立工作树、桌面链接、续发、漏报与跨进程 CLI 补报", async (t) => {
  const { db, task, dir, control, records, action } = prepare(t)
  await action("dispatch", { provider: "other" }, 422)
  await action("dispatch", { baseRef: "--bad" }, 422)
  await action("send", { message: "不应发送" }, 409)
  assert.equal(records("start").length, 0)

  const link = await action("dispatch", { baseRef: "origin/main", message: "补充需求 \$(false)" })
  assert.equal(link?.status, "运行中")
  assert.equal(link?.worktreePath, "/tmp/isolated workspace")
  assert.equal(link?.branch, "remy/" + link?.dispatchCode)
  assert.equal(link?.deepLink, "t3code://threads/env-1/thread-1")
  const card = node(db, task.id)
  assert.equal(card.t3DeepLink, link?.deepLink)
  assert.equal(card.t3Status, link?.status)
  const [start] = records("start")
  assert.deepEqual(start.args, [
    "thread",
    "start",
    "--json",
    "--provider",
    "codex",
    "--model",
    "gpt-6.3-astra",
    "--option",
    "reasoningEffort=ultra",
    "--worktree",
    "origin/main",
    "--branch",
    link?.branch,
    "--title",
    "[" + link?.dispatchCode + "] " + task.title,
    dir,
    "-",
  ])
  assert.ok(start.input.includes(task.bodyMd))
  assert.ok(start.input.includes("补充需求 $(false)"))
  assert.ok(start.input.includes(task.streamId!))
  assert.ok(start.input.includes(task.id))
  assert.equal(start.input.split(" stage report ").length, 7)
  await action("dispatch")
  assert.equal(records("start").length, 1)
  control({
    snapshot: {
      status: "waiting",
      activeRunId: null,
      pullRequests: [{ url: "https://github.com/a/b/pull/1" }, { url: "javascript:bad" }],
      linkedPullRequest: "https://github.com/a/b/pull/1",
      link: "[标题](t3-thread://v2/env-1/thread-1)",
    },
  })
  const waiting = await action("sync")
  assert.equal(waiting?.status, "T3 等待中")
  assert.equal(waiting?.deepLink, link?.deepLink)
  assert.deepEqual(waiting?.pullRequests, ["https://github.com/a/b/pull/1"])
  control({ snapshot: { status: "waiting", pendingRequestCount: 1 } })
  assert.equal((await action("sync"))?.status, "等你确认")
  control({ snapshot: { status: "waiting", pendingApproval: true } })
  assert.equal((await action("sync"))?.status, "等你确认")
  control({ snapshot: { status: "idle", latestRunId: null } })
  assert.equal((await action("sync"))?.status, "空闲")
  control({ snapshot: { status: "completed" } })
  const gap = await action("sync")
  assert.equal(gap?.syncState, "stage_pending")
  assert.equal(listSyncGaps(db)[0].expectedStageRevision, 1)
  assert.equal(node(db, task.id).stage, "clarify")
  const command = start.input.split("\n").find((line) => line.includes(" stage report "))!
  const execute = () =>
    JSON.parse(execFileSync("/bin/sh", ["-c", command], { cwd: dir, encoding: "utf8" }))
  assert.equal(execute().stageRevision, 2)
  assert.equal(execute().duplicate, true)
  assert.equal(node(db, task.id).stage, "plan")
  assert.equal((await action("sync"))?.status, "空闲")
  assert.deepEqual(listSyncGaps(db), [])
  const confirmed = await action("sync")
  control({ offline: true })
  const offline = await action("sync")
  assert.equal(offline?.status, "同步中断")
  assert.equal(offline?.lastSyncedAt, confirmed?.lastSyncedAt)
  assert.equal(offline?.lastSummary, confirmed?.lastSummary)
  assert.equal(offline?.deepLink, link?.deepLink)
  assert.equal(node(db, task.id).stage, "plan")
  assert.equal(listSyncGaps(db)[0].syncState, "stale")
  control({ snapshot: { status: "completed", latestRunId: "run-1" } })
  await action("send", { message: "状态未核对，不能续发" }, 409)
  assert.equal(records("send").length, 0)
  await action("sync")
  const queued = await action("send", { message: "继续实现计划" })
  assert.equal(queued?.syncState, "synced")
  control({ snapshot: { latestRunId: "run-2" } })
  const resumed = await action("sync")
  assert.equal(resumed?.status, "运行中")
  const [send] = records("send")
  assert.deepEqual(send.args, ["thread", "send", "--json", "thread-1", "-"])
  assert.ok(send.input.includes("继续实现计划"))
  assert.ok(send.input.includes('"expectedStageRevision":2'))
  assert.ok(!send.input.includes('"toStage":"plan"'))
  control({ snapshot: { latestRunId: "run-2", status: "completed" } })
  assert.equal((await action("sync"))?.syncState, "stage_pending")
  control({ sendError: true })
  await action("send", { message: "不能自动重发" }, 409)
  assert.equal(records("send").length, 2)
  for (const [status, label] of [
    ["failed", "失败"],
    ["interrupted", "已中断"],
  ]) {
    control({ snapshot: { status } })
    assert.equal((await action("sync"))?.status, label)
  }
})

async function returnedTask(t: TestContext) {
  const fixture = prepare(t)
  const { db, task, control, action } = fixture
  const c = context(db)
  const streamId = task.streamId!
  await action("dispatch")
  withTransaction(db, () => {
    for (let revision = 1; revision <= 6; revision++) {
      transition(c, streamId, { action: "advance", expectedStageRevision: revision })
    }
  })
  control({ snapshot: { status: "completed" } })
  assert.equal((await action("sync"))?.syncState, "synced")
  await delay(2) // Keep the return later than the last sync, even on a fast clock.
  withTransaction(db, () =>
    transition(c, streamId, { action: "return", expectedStageRevision: 7, reason: "补充测试" }),
  )
  return fixture
}

it("退回规划后未同步就续发，新运行直接结束且未回报时提示补报", async (t) => {
  const { action, control, db, records } = await returnedTask(t)
  control({ snapshot: { status: "completed", latestRunId: "run-2" } })
  const link = await action("send", { message: "按意见修改" })
  assert.equal(link?.syncState, "stage_pending")
  assert.equal(listSyncGaps(db)[0].expectedStageRevision, 8)
  assert.match(records("send")[0].input, /人工退回意见：补充测试/)
  assert.equal((await action("sync"))?.syncState, "stage_pending")
})

it("退回后续发排队时不把上一轮当漏报，重启后只核对新运行", async (t) => {
  const { action, control, records, reopen } = await returnedTask(t)
  assert.equal((await action("send", { message: "继续执行" }))?.syncState, "synced")
  control({ snapshot: { status: "queued", latestRunId: null } })
  assert.equal((await action("sync"))?.status, "排队中")
  reopen()
  control({ snapshot: { status: "idle", latestRunId: "run-2" } })
  assert.equal((await action("sync"))?.syncState, "stage_pending")
  assert.equal(records("send").length, 1)
})

it("续发返回前就已回报，排队快照和重启都不应把新运行误判为漏报", async (t) => {
  const { action, control, task, reopen } = await returnedTask(t)
  process.env.REMY_T3_TIMEOUT_MS = "5000"
  control({ reportOnSend: true, snapshot: { status: "completed" } })
  assert.equal((await action("send", { message: "继续执行" }))?.syncState, "synced")
  const db = reopen()
  assert.equal(taskExecution(db, task.id).streams[0].stageRevision, 9)
  control({ snapshot: { status: "completed", latestRunId: "run-2" } })
  assert.equal((await action("sync"))?.syncState, "synced")
  assert.deepEqual(listSyncGaps(db), [])
})

it("派发超时后按项目 ID 和短编号查回，同一执行线并发派发只启动一次", async (t) => {
  const { control, records, action } = prepare(t, true)
  control({ timeout: true })
  await Promise.all([action("dispatch"), action("dispatch")])
  const linked = await action("dispatch", { retry: true })
  assert.equal(linked?.t3ThreadId, "thread-1")
  assert.equal(linked?.syncState, "synced")
  assert.equal(records("start").length, 1)
  assert.equal(records("start")[0].args.at(-2), "project-1")
  assert.deepEqual(records("list")[0].args, ["thread", "list", "--project", "project-1", "--json"])
})

it("超时且断连，重启后只读恢复，不重复开线程或发送消息", async (t) => {
  const { control, records, action, task, reopen } = prepare(t)
  control({ timeout: true, listError: true })
  const failed = await action("dispatch")
  assert.equal(failed?.syncState, "error")
  assert.equal(failed?.t3ThreadId, null)
  control({ ambiguous: true })
  assert.match((await action("dispatch", { retry: true }))!.lastError!, /多个会话/)
  control({})
  const db = reopen()
  const stop = startT3Sync(db)
  t.after(stop)
  for (let i = 0; i < 100 && taskExecution(db, task.id).links[0].syncState !== "synced"; i++)
    await delay(25)
  const restored = taskExecution(db, task.id).links[0]
  assert.equal(restored.syncState, "synced")
  assert.equal(restored.dispatchCode, failed?.dispatchCode)
  assert.equal(restored.t3ThreadId, "thread-1")
  assert.equal(records("start").length, 1)
  assert.equal(records("send").length, 0)
})

it("派发未落地时仅允许人工明确重试，沿用派发编号和工作树基线", async (t) => {
  const { control, records, action } = prepare(t)
  control({ timeout: true, noThread: true })
  const first = await action("dispatch", { baseRef: "release/v2" })
  assert.equal(first?.syncState, "error")
  assert.equal((await action("dispatch"))?.syncState, "error")
  control({ listError: true })
  assert.equal((await action("dispatch", { retry: true }))?.syncState, "error")
  assert.equal(records("start").length, 1)
  control({})
  const second = await action("dispatch", { retry: true })
  assert.equal(second?.dispatchCode, first?.dispatchCode)
  assert.equal(second?.syncState, "synced")
  assert.deepEqual(records("start")[1].args, records("start")[0].args)
})

it("仅在原项目确认没有会话且明确重试后，才按原编号修正工作树起点", async (t) => {
  const { action, control, db, task, records, reopen } = prepare(t, true)
  control({ invalidBase: "typo" })
  const first = await action("dispatch", { baseRef: "typo" })
  assert.equal(first?.syncState, "error")
  assert.equal(first?.dispatchProject, "project-1")
  assert.equal(first?.dispatchBaseRef, "typo")
  db.prepare("UPDATE projects SET t3_project_id='other' WHERE id=?").run(task.projectId)
  const retry = { retry: true, baseRef: "origin/main" }
  assert.equal((await action("dispatch", { baseRef: retry.baseRef }))?.dispatchBaseRef, "typo")
  control({ listError: true })
  assert.equal((await action("dispatch", retry))?.dispatchBaseRef, "typo")
  assert.equal(records("start").length, 1)
  control({ invalidBase: "typo" })
  assert.equal((await action("dispatch", { retry: true }))?.syncState, "error")
  control({})
  const corrected = await action("dispatch", retry)
  assert.equal(corrected?.syncState, "synced")
  assert.equal(corrected?.dispatchCode, first.dispatchCode)
  assert.equal(corrected?.dispatchBaseRef, "origin/main")
  const starts = records("start")
  assert.equal(starts.length, 3)
  assert.deepEqual(starts[1].args, starts[0].args)
  const expected = starts[0].args.slice()
  expected[expected.indexOf("--worktree") + 1] = "origin/main"
  assert.deepEqual(starts[2].args, expected)
  for (const { args } of records("list")) assert.equal(args[args.indexOf("--project") + 1], "project-1")
  assert.equal(taskExecution(reopen(), task.id).links[0].dispatchBaseRef, "origin/main")
})

it("修正工作树起点时，回查不明不重建，查到原会话则保留原起点", async (t) => {
  const { action, control, records } = prepare(t)
  control({ timeout: true, listError: true })
  const first = await action("dispatch", { baseRef: "release" })
  assert.equal(first?.syncState, "error")
  const retry = { retry: true, baseRef: "main" }
  for (const mode of [{ ambiguous: true }, { omitTitle: true }]) {
    control(mode)
    assert.equal((await action("dispatch", retry))?.syncState, "error")
    assert.equal(records("start").length, 1)
  }
  control({})
  const found = await action("dispatch", retry)
  assert.equal(found?.t3ThreadId, "thread-1")
  assert.equal(found?.dispatchCode, first.dispatchCode)
  assert.equal(found?.dispatchBaseRef, "release")
  assert.equal(records("start").length, 1)
})

it("识别 T3 CLI 链接中的编码会话编号，并忽略其他会话的链接", () => {
  const ref = { threadId: "mcp:abc", link: "https://app.t3.codes/threads/local/mcp%3Aabc" }
  assert.equal(threadEnvironment(ref), "local")
  assert.equal(threadEnvironment({ ...ref, threadId: "mcp:xyz" }), null)
})

it("找不到项目或环境不匹配时不启动任务，修改项目后可重新派发", async (t) => {
  const { db, task, control, action, records } = prepare(t)
  control({ listError: true })
  await action("dispatch", {}, 422)
  control({})
  db.prepare("UPDATE projects SET t3_environment_id=? WHERE id=?").run("wrong-environment", task.projectId)
  await action("dispatch", {}, 422)
  assert.equal(records("start").length, 0)
  assert.equal(taskExecution(db, task.id).links.length, 0)
  db.prepare("UPDATE projects SET t3_environment_id=NULL WHERE id=?").run(task.projectId)
  assert.equal((await action("dispatch"))?.t3ThreadId, "thread-1")
  assert.equal(records("start").length, 1)
})

it("只读预览沿合并和拆分来源追溯，实际交接一致，引用和兄弟只提供必要信息", async (t) => {
  const { db, task, preview, records, action } = prepare(t, true)
  const c = context(db)
  const { projectId } = task
  const idea = createNode(c, { projectId, nodeKind: "idea", title: "最初议题", bodyMd: "最初背景" })
  const [proposal] = split(c, {
    sourceId: idea.id, children: [{ title: "拆分提案", bodyMd: "一份说明" }, { title: "无关拆分" }],
  }).children
  const other = createNode(c, { projectId, nodeKind: "proposal", title: "并入提案", bodyMd: "其他说明" })
  const req = merge(c, { sourceIds: [proposal.id, other.id], title: "直接需求" })
  recordEdge(c, req.id, task.id, "derive")
  updateNode(c, task.id, { targetVersion: "v2.0" })
  const sibling = derive(c, req.id, { title: "相关进度", bodyMd: "禁止附带兄弟正文" }, true)
  transition(c, sibling.streamId!, { action: "advance", expectedStageRevision: 1 })
  const note = createNode(c, { projectId, nodeKind: "note", title: "边界参考", bodyMd: "禁止附带引用正文" })
  recordEdge(c, task.id, note.id, "reference")
  const extra = createNode(c, { projectId, nodeKind: "note", title: "禁止附带二级引用" })
  recordEdge(c, note.id, extra.id, "reference")
  const foreign = saveProject(c, { name: "其他项目" })
  const outside = createNode(c, { projectId: foreign.id, nodeKind: "note", title: "禁止跨项目" })
  db.prepare(`INSERT INTO node_edges(id,source_node_id,target_node_id,relation,is_visual_only)
    VALUES ('foreign',?,?,'reference',1)`).run(outside.id, task.id)
  const before = db.prepare("SELECT total_changes() AS writes").get()
  const first = await preview()
  assert.deepEqual(await preview(), first)
  assert.deepEqual(db.prepare("SELECT total_changes() AS writes").get(), before)
  assert.deepEqual(records("list"), [])
  assert.equal(first.mode, "dispatch")
  const body = first.sections.map(({ heading, content }) => heading + "：" + content).join("\n\n")
  for (const content of [
    "演练", "project-1", task.title, task.bodyMd, "目标版本 v2.0", "直接需求", "合并来源 · 提案 · 拆分提案",
    "合并来源 · 提案 · 并入提案", "拆分来源 · 议题 · 最初议题", "最初背景", "相关进度 · 规划",
    "仅供参考", "边界参考",
  ]) assert.ok(body.includes(content), content)
  assert.equal(body.split("一份说明").length, 2)
  assert.doesNotMatch(body, /无关拆分|禁止/)
  await action("dispatch", { expectedVersion: first.version })
  assert.ok(records("start")[0].input.startsWith(body))
  const follow = await preview()
  assert.equal(follow.mode, "send")
  assert.match(JSON.stringify(follow.sections), /thread-1/)
  const send = { expectedVersion: follow.version, message: "只续发一次" }
  await action("send", send)
  await action("send", send, 409)
  assert.equal(records("send").length, 1)
  for (const { heading, content } of follow.sections) assert.ok(records("send")[0].input.includes(heading + "：" + content))
})

it("第九条直接引用及其变更使原 T3 预览失效", async (t) => {
  const { db, task, preview, records, action } = prepare(t, true)
  const c = context(db)
  function add(index: number) {
    const ref = createNode(c, {
      projectId: task.projectId, nodeKind: "note", title: "协作材料 " + index, bodyMd: "不发送引用正文",
    })
    recordEdge(c, ref.id, task.id, "reference")
    return ref
  }
  for (let i = 1; i <= 8; i++) add(i)
  const first = await preview()
  const extra = add(9)
  const next = await preview()
  assert.notEqual(first.version, next.version)
  await action("dispatch", { expectedVersion: first.version }, 409)
  updateNode(c, extra.id, { title: "新材料", expectedBodyRevision: extra.bodyRevision })
  const fresh = await preview()
  assert.notEqual(next.version, fresh.version)
  await action("dispatch", { expectedVersion: next.version }, 409)
  assert.equal(records("start").length, 0)
  await action("dispatch", { expectedVersion: fresh.version })
  const handoff = records("start")[0].input
  assert.match(handoff, /协作材料 8/)
  assert.match(handoff, /其余 1 条引用已省略/)
  assert.doesNotMatch(handoff, /不发送引用正文/)
})

it("快捷来源与项目变更使确认失效，包括 T3 正在核对项目时的修改", async (t) => {
  const { db, task, preview, action, records, control } = prepare(t, true)
  const c = context(db)
  const topic = createNode(c, { nodeKind: "idea", projectId: task.projectId, title: "快捷来源", bodyMd: "一键生成" })
  recordEdge(c, topic.id, task.id, "derive")
  const first = await preview()
  assert.match(JSON.stringify(first.sections), /快捷来源 · 议题 · 快捷来源/)
  assert.doesNotMatch(JSON.stringify(first.sections), /上游需求/)
  updateNode(c, topic.id, { expectedBodyRevision: 1, bodyMd: "已修改" })
  await action("dispatch", { expectedVersion: first.version }, 409)
  const updated = await preview()
  saveProject(c, { t3ProjectId: "different" }, task.projectId!)
  await action("dispatch", { expectedVersion: updated.version }, 409)
  assert.deepEqual(records("list"), [])
  const latest = await preview()
  control({ editOnList: db.location() })
  await action("dispatch", { expectedVersion: latest.version }, 409)
  assert.equal(records("list").length, 1)
  assert.equal(records("start").length, 0)
  assert.deepEqual(taskExecution(db, task.id).links, [])
})

it("手动冻结、无项目、已完成和未核实的会话均不能直接派发", async (t) => {
  const { db, task, preview, action, records, control } = prepare(t)
  const c = context(db)
  const orphan = createNode(c, { nodeKind: "task", title: "独立任务" })
  assert.equal((await preview(orphan.id)).mode, "blocked")
  freeze(c, [task.id], false)
  const frozen = await preview()
  assert.equal(frozen.mode, "thaw")
  await action("dispatch", { expectedVersion: frozen.version }, 409)
  assert.equal(node(db, task.id).status, "snoozed")
  freeze(c, [task.id], true)
  control({ snapshot: { status: "new-unknown-state" } })
  await action("dispatch", { expectedVersion: (await preview()).version })
  const unknown = await preview()
  assert.equal(unknown.mode, "sync")
  await action("send", { expectedVersion: unknown.version, message: "不可发送" }, 409)
  control({})
  await action("sync")
  assert.equal((await preview()).mode, "send")
  for (let revision = 1; revision <= 6; revision++) {
    transition(c, task.streamId!, { action: "advance", expectedStageRevision: revision })
  }
  transition(c, task.streamId!, { action: "accept", expectedStageRevision: 7 })
  const done = await preview()
  assert.equal(done.mode, "blocked")
  await action("send", { expectedVersion: done.version, message: "不可发送" }, 409)
  assert.equal(records("start").length, 1)
  assert.deepEqual(records("send"), [])
})

const [codex, neon, opus] = T3_ENGINE_PRESETS.map((preset) => preset.engine)
const custom: T3Engine = {
  providerInstanceId: "local:custom", model: "team/test-v1+fast",
  options: [{ id: "zeta", value: "true" }, { id: "Alpha", value: "v2:4/5" }],
  workflowMode: "inherit",
}

it("主控预设按提供方、模型及选项匹配，模式单独控制，规范化不改动原值", () => {
  assert.deepEqual(DEFAULT_T3_ENGINE, codex)
  assert.deepEqual([codex, neon, opus, custom].map(t3EngineShortLabel), ["Codex", "Neon", "Opus", custom.model])
  assert.equal(matchT3EnginePreset({ ...neon, workflowMode: "inherit" })?.id, "neon-multi")
  assert.equal(matchT3EnginePreset({ ...neon, options: [] }), undefined)
  const normalized = normalizeT3Engine(custom)
  assert.deepEqual(normalized.options.map(({ id }) => id), ["Alpha", "zeta"])
  assert.deepEqual(custom.options.map(({ id }) => id), ["zeta", "Alpha"])
})

for (const engine of [codex, neon, opus, custom, { ...neon, workflowMode: "inherit" } as const]) {
  it("主控参数、指令和落库一致，续发不再附加指令 " + engine.model + " " + engine.workflowMode, async (t) => {
    const { db, action, preview, records, readEngine } = prepare(t, true)
    const before = await preview()
    assert.equal(before.engineSource, "default")
    assert.equal(before.projectDefaultEngine, null)
    const link = await action("dispatch", { engine, expectedVersion: before.version })
    const normalized = normalizeT3Engine(engine)
    assert.deepEqual(link?.dispatchEngine, normalized)
    assert.equal(db.prepare("SELECT dispatch_engine_json FROM t3_thread_links").get()?.dispatch_engine_json, JSON.stringify(normalized))
    const [start] = records("start")
    assert.deepEqual(start.args.slice(0, start.args.indexOf("--worktree")), [
      "thread", "start", "--json", "--provider", engine.providerInstanceId, "--model", engine.model,
      ...normalized.options.flatMap(({ id, value }) => ["--option", id + "=" + value]),
    ])
    const directive = WORKFLOW_MODE_DIRECTIVES.multi_agent
    const multi = engine.workflowMode === "multi_agent"
    assert.equal(start.input.startsWith(directive + "\n\n"), multi)
    assert.equal(start.input.split(directive).length, multi ? 2 : 1)
    const after = await preview()
    assert.equal(after.engineSource, "dispatch")
    assert.deepEqual(after.link?.dispatchEngine, normalized)
    assert.deepEqual(await readEngine(), { engine: normalized, source: "dispatch" })
    assert.deepEqual(records("configure"), [])
    await action("send", { message: "禁止改选", engine: opus, expectedVersion: after.version }, 422)
    const follow = await action("send", { message: "继续", expectedVersion: after.version })
    assert.deepEqual(follow?.dispatchEngine, normalized)
    assert.equal(records("send").length, 1)
    assert.equal(records("send")[0].input.includes(directive), false)
  })
}

it("新派发省略引擎沿用 Codex，项目默认和执行线变化会废弃已预览版本", async (t) => {
  const { db, task, action, preview, records } = prepare(t, true)
  const c = context(db)
  const first = await preview()
  saveProject(c, { defaultT3Engine: neon }, task.projectId!)
  const configured = await preview()
  assert.deepEqual(configured.defaultEngine, codex)
  assert.equal(configured.engineSource, "project")
  assert.deepEqual(configured.projectDefaultEngine, neon)
  await action("dispatch", { expectedVersion: first.version, engine: opus }, 409)
  transition(c, task.streamId!, { action: "advance", expectedStageRevision: 1 })
  await action("dispatch", { expectedVersion: configured.version, engine: neon }, 409)
  const next = await preview()
  updateNode(c, task.id, { bodyMd: "修改", expectedBodyRevision: 1 })
  await action("dispatch", { expectedVersion: next.version, engine: neon }, 409)
  assert.deepEqual(records("list"), [])
  assert.deepEqual(taskExecution(db, task.id).links, [])
  const link = await action("dispatch")
  assert.deepEqual(link?.dispatchEngine, codex)
  assert.equal(records("start")[0].args[4], "codex")
})

it("显式主控必须带版本，非法字段和敏感选项在任何 CLI 操作前返回 422", async (t) => {
  const { db, task, action, preview, records } = prepare(t)
  const { version } = await preview()
  await action("dispatch", { engine: codex }, 422)
  const unsafe = ["apiKey", "accessToken", "secret", "Auth", "password", "Cookies", "credential", "BEARER"]
  const patches = [
    ...unsafe.map((id) => ({ options: [{ id, value: "hidden" }] })),
    ...["-flag", "a b", "a\nb", "'q'", "bad=extra", "x".repeat(129), "a\0"].flatMap((value) =>
      [{ providerInstanceId: value }, { model: value }, { options: [{ id: "effort", value }] }, { options: [{ id: value, value: "a" }] }]),
    { options: [codex.options[0], codex.options[0]] },
    { options: Array.from({ length: 17 }, (_, n) => ({ id: "test" + n, value: "yes" })) },
    { workflowMode: "other" }, { extra: true }, { options: [{ id: "effort", value: true }] },
  ]
  for (const patch of patches) await action("dispatch", { engine: { ...codex, ...patch }, expectedVersion: version }, 422)
  assert.deepEqual(taskExecution(db, task.id).links, [])
  for (const command of ["list", "start", "show", "configure", "send"]) assert.deepEqual(records(command), [])
})

it("同一任务主线和批次分开记录引擎，修改绑定、send 和 retry 事件分别使旧快照失效", async (t) => {
  const { db, task, preview, action, control, records } = prepare(t)
  const c = context(db)
  const [, batch] = createBatch(c, task.id, { title: "单独执行", required: true }).streams
  await action("dispatch", { engine: neon, expectedVersion: (await preview()).version })
  control({ threadId: "thread-2" })
  await action("dispatch", { engine: opus, expectedVersion: (await preview(task.id, batch.id)).version }, 200, batch.id)
  assert.deepEqual(taskExecution(db, task.id).links.map(({ dispatchEngine }) => dispatchEngine), [neon, opus])
  const first = await preview()
  db.prepare("UPDATE t3_thread_links SET dispatch_engine_json=? WHERE stream_id=?").run(JSON.stringify(codex), task.streamId)
  await action("send", { expectedVersion: first.version, message: "旧绑定" }, 409)
  for (const type of ["t3.retry", "t3.send", "t3.retry"]) {
    const previous = await preview()
    event(c, type, task.id, {}, task.streamId)
    await action("send", { expectedVersion: previous.version, message: "已过期" }, 409)
  }
  assert.deepEqual(records("send"), [])
  const stable = await preview()
  db.exec("UPDATE t3_thread_links SET last_synced_at='changed'")
  assert.equal((await preview()).version, stable.version)
})

it("项目未指定环境也要保存本机环境，切换或丢失环境后禁止重启", async (t) => {
  const { db, task, action, control, dir, records, preview } = prepare(t, true)
  const file = join(dir, "userdata", "environment-id")
  assert.equal((await preview()).destination?.environment, null)
  control({ invalidBase: "typo" })
  const first = await action("dispatch", { baseRef: "typo" })
  assert.equal(first?.environmentId, "env-1")
  control({})
  const retry = { retry: true, baseRef: "main", engine: neon, expectedVersion: (await preview()).version }
  writeFileSync(file, "env-2")
  await action("dispatch", retry, 422)
  rmSync(file)
  await action("dispatch", retry, 422)
  assert.deepEqual(taskExecution(db, task.id).links[0], first)
  assert.equal(records("start").length, 1)

  db.exec("UPDATE t3_thread_links SET environment_id=NULL")
  for (const current of [null, "env-1"]) {
    if (current) writeFileSync(file, current)
    await action("dispatch", { retry: true, baseRef: "main" }, 422)
    assert.equal(records("start").length, 1)
    assert.deepEqual(taskExecution(db, task.id).links[0], { ...first, environmentId: null })
  }
})

it("项目未指定环境时也从已有会话链接核对派发环境", async (t) => {
  const { action, control, dir, records } = prepare(t, true)
  rmSync(join(dir, "userdata", "environment-id"))
  const file = join(dir, "thread.json")
  writeFileSync(file, JSON.stringify({ threadId: "other", title: "其他", link: "t3code://threads/env-1/other" }))
  control({ invalidBase: "typo" })
  assert.equal((await action("dispatch", { baseRef: "typo" }))?.environmentId, "env-1")
  const local = join(dir, "userdata", "environment-id")
  writeFileSync(local, "env-2")
  await action("dispatch", { retry: true }, 422)
  rmSync(local)
  writeFileSync(file, JSON.stringify({ threadId: "other", title: "其他", environmentId: "env-2" }))
  await action("dispatch", { retry: true }, 422)
  assert.equal(records("start").length, 1)
})

it("同一会话的环境字段与链接冲突时拒绝重试，保留原绑定", async (t) => {
  const { db, task, action, control, dir, records, preview } = prepare(t, true)
  control({ invalidBase: "typo" })
  const first = await action("dispatch", { baseRef: "typo" })
  assert.equal(first?.environmentId, "env-1")
  const thread = {
    threadId: "mcp:other", title: "其他会话", environmentId: "env-1",
    link: "https://app.t3.codes/threads/env-2/mcp%3Aother",
  }
  writeFileSync(join(dir, "thread.json"), JSON.stringify(thread))
  control({})
  await action("dispatch", { retry: true, baseRef: "main", engine: neon, expectedVersion: (await preview()).version }, 422)
  assert.equal(records("start").length, 1)
  assert.deepEqual(taskExecution(db, task.id).links[0], first)
  assert.throws(() => threadEnvironment(thread), T3Error)
})

it("环境复核时不同会话分别指向两个环境，即使本机没有环境文件也禁止重试", async (t) => {
  const { db, task, action, control, dir, records } = prepare(t, true)
  control({ invalidBase: "typo" })
  const first = await action("dispatch", { baseRef: "typo" })
  rmSync(join(dir, "userdata", "environment-id"))
  writeFileSync(join(dir, "thread.json"), JSON.stringify({ threadId: "one", title: "甲", environmentId: "env-1" }))
  control({ lateThread: { threadId: "two", title: "乙", link: "t3code://threads/env-2/two" } })
  await action("dispatch", { retry: true, baseRef: "main" }, 422)
  assert.equal(records("start").length, 1)
  assert.deepEqual(taskExecution(db, task.id).links[0], first)
})

it("续发超时即消耗已核对版本，同步恢复也不能重放", async (t) => {
  const { action, control, records, preview, reopen } = prepare(t)
  await action("dispatch")
  const first = await preview()
  const send = { expectedVersion: first.version, message: "只执行一次" }
  control({ timeout: true })
  await action("send", send, 409)
  assert.match((await preview()).link?.lastError ?? "", /响应超时/)
  control({})
  reopen()
  await action("sync")
  const fresh = await preview()
  assert.deepEqual({ ...fresh, version: first.version }, first)
  assert.notEqual(fresh.version, first.version)
  await action("send", send, 409)
  assert.equal(records("send").length, 1)
  await action("send", { ...send, expectedVersion: fresh.version })
  assert.equal(records("send").length, 2)
})

it("失败后重开保留原目标，环境变化禁止改选，查无原线程后可复用或明确改选", async (t) => {
  const { db, task, control, action, records, preview, reopen, dir } = prepare(t, true)
  const environment = join(dir, "userdata", "environment-id")
  writeFileSync(environment, "env-1")
  saveProject(context(db), { t3EnvironmentId: "env-1" }, task.projectId!)
  control({ stderr: "model unavailable" })
  const failed = await action("dispatch", { engine: neon, expectedVersion: (await preview()).version, baseRef: "release" })
  assert.deepEqual(failed?.dispatchEngine, neon)
  assert.equal(failed?.environmentId, "env-1")
  const restored = reopen()
  assert.deepEqual(taskExecution(restored, task.id).links[0], failed)
  saveProject(context(restored), { t3ProjectId: "replacement", defaultT3Engine: opus }, task.projectId!)
  const retry = await preview()
  assert.equal(retry.mode, "retry")
  assert.equal(retry.engineSource, "dispatch")
  writeFileSync(environment, "env-2")
  await action("dispatch", { retry: true, engine: opus, expectedVersion: retry.version, baseRef: "new" }, 422)
  assert.deepEqual(taskExecution(restored, task.id).links[0], failed)
  assert.equal(records("start").length, 1)
  writeFileSync(environment, "env-1")
  const second = await action("dispatch", { retry: true })
  assert.deepEqual(second?.dispatchEngine, neon)
  assert.deepEqual(records("start")[0].args, records("start")[1].args)
  const fresh = await preview()
  assert.notEqual(fresh.version, retry.version)
  control({})
  await action("dispatch", { retry: true, engine: opus, expectedVersion: retry.version }, 409)
  const linked = await action("dispatch", { retry: true, expectedVersion: fresh.version, engine: opus, baseRef: "new" })
  assert.deepEqual(linked?.dispatchEngine, opus)
  assert.equal(linked?.dispatchCode, failed?.dispatchCode)
  assert.equal(linked?.dispatchProject, "project-1")
  assert.equal(linked?.dispatchBaseRef, "new")
  assert.equal(records("start")[2].args[4], "cursor")
  assert.equal(records("start")[2].args.at(-2), "project-1")
  assert.ok(records("list").every(({ args }) => args[3] === "project-1"))
})

it("重试查回已有会话时不覆盖原主控或起点，也不启动新线程", async (t) => {
  const { control, action, records, preview } = prepare(t)
  control({ timeout: true, listError: true })
  const first = await action("dispatch", { engine: neon, expectedVersion: (await preview()).version, baseRef: "release" })
  control({})
  const result = await action("dispatch", { retry: true, engine: opus, expectedVersion: (await preview()).version, baseRef: "other" })
  assert.equal(result?.t3ThreadId, "thread-1")
  assert.equal(result?.dispatchBaseRef, first?.dispatchBaseRef)
  assert.deepEqual(result?.dispatchEngine, neon)
  assert.equal(records("start").length, 1)
  assert.deepEqual(records("send"), [])
})

it("查回期间执行线变更使重试失效，原引擎和编号仍有效", async (t) => {
  const { db, task, action, preview, control, records } = prepare(t)
  control({ invalidBase: "typo" })
  const failed = await action("dispatch", { baseRef: "typo" })
  control({ edit: { command: "list", path: db.location(), sql: "UPDATE task_work_streams SET stage_revision=stage_revision+1" } })
  await action("dispatch", { retry: true, expectedVersion: (await preview()).version, baseRef: "main", engine: opus }, 409)
  assert.deepEqual(taskExecution(db, task.id).links[0], failed)
  assert.equal(records("start").length, 1)
})

it("CLI 错误只返回固定诊断，stderr 不写入事件、HTTP 或 Agent 输出", async (t) => {
  const { db, task, control, action, records, preview } = prepare(t)
  const secret = "secret-do-not-copy"
  const errors = [
    [{ earlyError: "provider unavailable " + secret }, "模型或提供方不可用，请修改主控选择"],
    [{ stderr: "unknown model " + secret }, "模型或提供方不可用，请修改主控选择"],
    [{ stderr: "invalid option " + secret }, "T3 参数无效，请检查模型选项"],
    [{ stderr: "project not found " + secret }, "T3 项目配置无效，请核对项目设置"],
    [{ stderr: secret }, "T3 命令失败，请核对本机连接和项目配置"],
    [{ invalidJson: true }, "T3 未返回有效 JSON"],
    [{ timeout: true, noThread: true }, "T3 响应超时"],
  ] as const
  for (const [index, [fixture, diagnostic]] of errors.entries()) {
    control(fixture)
    const link = await action("dispatch", { retry: index > 0, message: "x".repeat(300000) })
    assert.equal(link?.lastError, diagnostic)
    const detail = agentTools.find((tool) => tool.name === "remy_get_node")!.cli(db, { nodeId: task.id })
    assert.equal(JSON.stringify([link, detail, await preview(), snapshot(db)]).includes(secret), false)
  }
  assert.equal(records("start").length, errors.length - 1)
})

const live = {
  threadId: "thread-1", environmentId: "env-1", projectId: "project-1",
  modelSelection: {
    providerInstanceId: "historical", model: "test", options: { Token: "hidden", apikey: "hidden", speed: 2, auto: true },
    extra: "hidden",
  },
  private: "hidden",
}
const liveResult = {
  source: "live",
  engine: {
    providerInstanceId: "historical", model: "test", workflowMode: "inherit",
    options: [{ id: "auto", value: "true" }, { id: "speed", value: "2" }],
  },
}

it("历史主控只读核验身份、过滤凭据、必要时用 show 补充身份，永不回填", async (t) => {
  const { db, action, readEngine, control, records, preview, task } = prepare(t, true)
  await readEngine(404)
  await action("dispatch")
  await readEngine(404, "other")
  await readEngine(404, task.id, "other")
  db.exec("UPDATE t3_thread_links SET dispatch_engine_json=NULL")
  const before = snapshot(db)
  const version = (await preview()).version
  control({ config: live })
  assert.deepEqual(await readEngine(), liveResult)
  assert.deepEqual(records("configure")[0].args, ["thread", "configure", "--json", "thread-1"])
  assert.equal(records("show").length, 1)
  control({ config: { modelSelection: live.modelSelection } })
  assert.deepEqual(await readEngine(), liveResult)
  assert.deepEqual(records("show")[1].args, ["thread", "show", "--messages", "0", "--json", "thread-1"])
  for (const config of [
    {}, { ...live, threadId: "other" }, { ...live, environmentId: "wrong" }, { ...live, projectId: "wrong" },
    { ...live, modelSelection: { ...live.modelSelection, model: "-bad" } },
    { ...live, link: "https://app.t3.codes/threads/wrong/thread-1" },
  ]) {
    control({ config })
    assert.deepEqual(await readEngine(), { engine: null, source: "unknown" })
  }
  control({ config: { modelSelection: live.modelSelection }, snapshot: { environmentId: "wrong" } })
  assert.deepEqual(await readEngine(), { engine: null, source: "unknown" })
  control({ offline: true })
  assert.deepEqual(await readEngine(), { engine: null, source: "unknown" })
  control({ slow: true })
  assert.deepEqual(await readStreamEngine(db, task.id, task.streamId!, AbortSignal.abort()), { engine: null, source: "unknown" })
  process.env.REMY_T3_TIMEOUT_MS = "5000"
  const start = Date.now()
  assert.deepEqual(await readEngine(), { engine: null, source: "unknown" })
  assert.ok(Date.now() - start < 4500)
  assert.equal((await preview()).version, version)
  assert.deepEqual(snapshot(db), before)
  db.exec("UPDATE t3_thread_links SET environment_id=NULL")
  const calls = records("configure").length
  assert.deepEqual(await readEngine(), { engine: null, source: "unknown" })
  assert.equal(records("configure").length, calls)
})

for (const [sql, status] of [
  ["UPDATE t3_thread_links SET detached_at='now'", 404],
  ["UPDATE nodes SET archived_at='now'", 404],
  ["UPDATE projects SET archived_at='now'", 404],
  ["UPDATE task_work_streams SET cancelled_at='now'", 404],
  ["UPDATE t3_thread_links SET environment_id='other'", 409],
  ["UPDATE t3_thread_links SET dispatch_project='other'", 409],
  ["UPDATE t3_thread_links SET t3_thread_id='other'", 409],
] as const) {
  it("历史核对完成后再次校验有效绑定 " + sql, async (t) => {
    const { action, db, control, readEngine } = prepare(t, true)
    await action("dispatch")
    db.exec("UPDATE t3_thread_links SET dispatch_engine_json=NULL")
    control({ config: live, edit: { command: "configure", path: db.location(), sql } })
    const response = await readEngine(status)
    assert.doesNotMatch(JSON.stringify(response), /historical|hidden/)
  })
}

it("复核原项目时发现同号线程或不完整标题，保留原记录并阻止重复启动", async (t) => {
  const { action, control, db, task, records, dir, preview } = prepare(t, true)
  await action("dispatch", { retry: true }, 409)
  assert.deepEqual(records("list"), [])
  control({ invalidBase: "typo" })
  const first = await action("dispatch", { baseRef: "typo" })
  for (const title of ["[" + first?.dispatchCode + "] 迟到的线程", ""]) {
    rmSync(join(dir, "first-lookup"), { force: true })
    control({ lateThread: { threadId: "late", title } })
    await action("dispatch", { retry: true, baseRef: "main", engine: neon, expectedVersion: (await preview()).version }, 409)
    assert.deepEqual(taskExecution(db, task.id).links[0], first)
    assert.equal(records("start").length, 1)
  }
})
