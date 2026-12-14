import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { it, type TestContext } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { TaskExecution, type HandoffPreview } from "../packages/shared/src"
import { openDatabase, withTransaction } from "../apps/server/src/db"
import { context, node, recordEdge } from "../apps/server/src/domain/model"
import { saveProject } from "../apps/server/src/domain/layout"
import { createNode, derive, freeze, merge, split, updateNode } from "../apps/server/src/domain/nodes"
import { transition } from "../apps/server/src/domain/stages"
import { threadEnvironment } from "../apps/server/src/domain/t3-cli"
import { listSyncGaps, taskExecution } from "../apps/server/src/domain/t3"
import { createApp } from "../apps/server/src/routes/app"
import { startT3Sync } from "../apps/server/src/routes/t3"
import { temp } from "./support"

// All four T3 operations run against this subprocess. A timeout may happen
// after creation, before creation, or while the project list is unavailable.
const fixture = `#!/usr/bin/env node
const { readFileSync, writeFileSync, appendFileSync, existsSync } = require("node:fs")
const args = process.argv.slice(2)
const input = readFileSync(0, "utf8")
const control = JSON.parse(readFileSync(__dirname + "/control.json", "utf8"))
const file = __dirname + "/thread.json"
const option = name => args[args.indexOf(name) + 1]
appendFileSync(__dirname + "/calls", JSON.stringify({ args, input }) + "\\n")
if (args[0] !== "thread" || !args.includes("--json") || control.offline) process.exit(1)
const operation = args[1]
if (operation === "start") {
  if (option("--worktree") === control.invalidBase) process.exit(1)
  const thread = {
    threadId: "thread-1", projectId: "project-1", title: option("--title"),
    branch: option("--branch"), worktreePath: "/tmp/isolated workspace",
    link: "https://app.t3.codes/threads/env-1/thread-1",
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
  if (control.ambiguous) list.push({ ...list[0], threadId: "thread-2" })
  if (control.omitTitle) delete list[0].title
  console.log(JSON.stringify(list))
} else if (operation === "show") {
  if (args.at(-1) !== "thread-1" || option("--messages") !== "0") process.exit(1)
  const thread = JSON.parse(readFileSync(file, "utf8"))
  console.log(JSON.stringify({ thread: {
    ...thread, status: "running", latestRunId: "run-1", pendingRequestCount: 0, ...control.snapshot,
  }, messages: [], error: null }))
} else if (operation === "send") {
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
  const control = (mode: object) => writeFileSync(join(dir, "control.json"), JSON.stringify(mode))
  const original = {
    bin: process.env.REMY_T3_BIN,
    timeout: process.env.REMY_T3_TIMEOUT_MS,
    home: process.env.T3CODE_HOME,
  }
  writeFileSync(bin, fixture, { mode: 0o755 })
  control({})
  process.env.REMY_T3_BIN = bin
  process.env.REMY_T3_TIMEOUT_MS = "1000"
  process.env.T3CODE_HOME = dir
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
  async function action(operation: string, body = {}, status = 200) {
    const response = await app.request(
      "http://127.0.0.1/api/streams/" + task.streamId + "/" + operation,
      {
        method: "POST",
        headers: { host: "127.0.0.1", origin: "http://127.0.0.1" },
        body: JSON.stringify(body),
      },
    )
    const data = await response.json()
    assert.equal(response.status, status, JSON.stringify(data))
    if (status === 422) assert.equal(data.error.code, "invalid_input")
    return status === 200 ? TaskExecution.parse(data).links[0] : null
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
    return await response.json() as HandoffPreview
  }
  return { db, task, dir, control, records, action, reopen, preview }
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
