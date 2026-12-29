import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { join } from "node:path"
import { it, type TestContext } from "node:test"
import { chromium } from "playwright"
import { T3_ENGINE_PRESETS, T3_IMAGE_MESSAGE_LIMIT, type HandoffPreview } from "../packages/shared/src"
import { createCanvasImage, saveProject } from "../apps/server/src/domain/layout"
import { context, node } from "../apps/server/src/domain/model"
import { convertNode, createNode, derive, updateNode } from "../apps/server/src/domain/nodes"
import { createBatch } from "../apps/server/src/domain/t3"
import { operateT3 } from "../apps/server/src/domain/t3-bridge"
import { handoff } from "../apps/server/src/domain/t3-cli"
import { previewHandoff } from "../apps/server/src/domain/t3-handoff"
import { imageMarker } from "../apps/server/src/domain/t3-images"
import { root as workspace } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import { fakeAuth } from "./t3-project-fixture"
import { fileSetup, png } from "./support"

const env = "env-test"
const projectId = "project-test"
const access = "only-for-this-mock"
const root = "http://127.0.0.1"
const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64")
const cli = `#!${process.execPath}
${fakeAuth}
const args = process.argv.slice(2)
const state = JSON.parse(require("node:fs").readFileSync(__dirname + "/state.json"))
if (args[1] === "list") console.log(JSON.stringify(state.threads))
else if (args[1] === "show") {
  const thread = state.threads.find(t => t.threadId === args.at(-1))
  console.log(JSON.stringify({thread,messages:state.messages,error:null}))
} else process.exit(1)
`

function initRepository(path: string, branch = "main") {
  execFileSync("git", ["init", "--quiet", "--initial-branch", branch, path])
  execFileSync("git", [
    "-C", path, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "core.hooksPath=/dev/null",
    "commit", "--quiet", "--no-gpg-sign", "--allow-empty", "-m", "fixture",
  ])
}

async function fixture(t: TestContext, { count = 2, repository = true } = {}) {
  const work = fileSetup(t)
  const { c, db, app, dir, upload, req } = work
  if (repository) initRepository(dir)
  const home = join(dir, "userdata")
  mkdirSync(home)
  const bin = join(dir, "t3.cjs")
  writeFileSync(bin, cli, { mode: 0o755 })
  const previous = { T3CODE_HOME: process.env.T3CODE_HOME, REMY_T3_BIN: process.env.REMY_T3_BIN }
  process.env.T3CODE_HOME = dir
  process.env.REMY_T3_BIN = bin
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  const threads: { threadId: string; title: string; environmentId: string; projectId: string; status: string }[] = []
  const messages: { role: string; text: string; attachments?: unknown[] }[] = []
  const save = () => writeFileSync(join(dir, "state.json"), JSON.stringify({ threads, messages }))
  save()
  const mock = {
    scope: "orchestration:read orchestration:operate", expires: 600,
    revoked: false, missingTool: "", environment: env, directory: dir, busy: false, badUrl: false,
    projectEnvironment: env, trackedFolders: [] as { path: string }[],
    uploaded: [] as Buffer[], prepared: [] as string[], discarded: [] as string[], redirected: 0,
    writes: [] as Record<string, any>[], failUpload: 0, redirectUpload: false,
    dropResponse: false, missingMessage: false, includeAttachments: false, reject: false, wrongThread: false,
    afterUpload: () => {}, save, threads, messages,
  }
  let origin = ""
  let callback = ""
  let challenge = ""
  const server = createServer(async (request, response) => {
    const json = (data: unknown, status = 200) =>
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data))
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    const path = request.url!
    if (path === "/.well-known/oauth-authorization-server") return json({
      issuer: origin, registration_endpoint: origin + "/oauth/mcp/register",
      authorization_endpoint: origin + "/oauth/mcp/authorize", token_endpoint: origin + "/oauth/mcp/token",
      response_types_supported: ["code"], token_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"], grant_types_supported: ["authorization_code"],
    })
    if (path === "/oauth/mcp/register") {
      const data = JSON.parse(body.toString())
      callback = data.redirect_uris[0]
      return json({ ...data, client_id: "local-client" }, 201)
    }
    if (path.startsWith("/oauth/mcp/authorize?")) {
      const query = new URL(path, origin).searchParams
      challenge = query.get("code_challenge")!
      const params = new URLSearchParams({ code: "local-code", state: query.get("state")!, iss: origin })
      return response.writeHead(303, { Location: callback + "?" + params }).end()
    }
    if (path === "/oauth/mcp/token") {
      const params = new URLSearchParams(body.toString())
      assert.equal(params.get("redirect_uri"), callback)
      assert.equal(params.get("resource"), origin + "/mcp")
      assert.equal(params.get("code"), "local-code")
      assert.equal(createHash("sha256").update(params.get("code_verifier")!).digest("base64url"), challenge)
      return json({ access_token: access, token_type: "Bearer", expires_in: mock.expires, scope: mock.scope })
    }
    if (path === "/api/projects" && request.headers.authorization === "Bearer fake-read")
      return json({ projects: [{ id: projectId, title: "项目", workspaceRoot: dir, deletedAt: null }] })
    if (path === "/redirect") mock.redirected++
    if (request.headers.authorization !== "Bearer " + access || mock.revoked) return json({ error: access }, 401)
    if (path.startsWith("/api/attachments/upload/")) {
      assert.equal(request.method, "POST")
      assert.equal(request.headers["content-type"], body.equals(gif) ? "image/gif" : "image/png")
      mock.uploaded.push(body)
      mock.afterUpload()
      if (mock.redirectUpload) return response.writeHead(307, { Location: "/redirect" }).end()
      if (mock.failUpload === mock.uploaded.length) return json({ token: access, path }, 500)
      return response.writeHead(204).end()
    }
    if (path !== "/mcp" || request.method !== "POST") return response.writeHead(405).end()
    const { id, method, params } = JSON.parse(body.toString())
    const rpc = (result: unknown) => json({ jsonrpc: "2.0", id, result })
    if (method === "initialize") return rpc({
      protocolVersion: params.protocolVersion, serverInfo: { name: "fixture", version: "1" }, capabilities: { tools: {} },
    })
    if (method === "notifications/initialized") return response.writeHead(202).end()
    if (method === "tools/list") {
      const properties = Object.fromEntries([
        "threadId", "projectId", "workspaceStrategy", "modelSelection", "title", "message", "clientRequestId", "attachments",
      ].map((key) => [key, {}]))
      return rpc({ tools: [
        "t3_attachment_prepare_upload", "t3_attachment_discard", "t3_thread_launch", "t3_thread_send_attachments",
      ].filter((name) => name !== mock.missingTool).map((name) => ({ name, inputSchema: { type: "object", properties } })) })
    }
    const result = (structuredContent: unknown) => rpc({ content: [], structuredContent })
    const args = params.arguments
    switch (params.name) {
      case "t3_environment_read": return result({ environmentId: mock.environment })
      case "t3_project_read": return result({
        id: projectId, workspaceRoot: mock.directory, deletedAt: null,
        environmentId: mock.projectEnvironment, trackedFolders: mock.trackedFolders,
      })
      case "t3_thread_read": return result({ thread: {
        threadId: mock.wrongThread ? "another" : args.threadId, projectId, archived: false,
        status: mock.busy ? "running" : "idle", activeRunId: null, pendingRequestCount: 0,
      } })
      case "t3_attachment_prepare_upload": {
        mock.prepared.push(args.upload.name)
        const attachmentId = "pending-" + mock.prepared.length
        const relativeUrl = "/api/attachments/upload/" + attachmentId
        return result({ attachmentId, relativeUrl, uploadUrl: (mock.badUrl ? "http://127.0.0.1:1" : origin) + relativeUrl })
      }
      case "t3_attachment_discard":
        mock.discarded.push(args.attachmentId)
        return result({})
      case "t3_thread_launch":
      case "t3_thread_send_attachments": {
        mock.writes.push(args)
        if (mock.reject) return rpc({ isError: true, content: [{ type: "text", text: "invalid_request " + access }] })
        const threadId = args.threadId ?? "thread-" + mock.writes.length
        if (!args.threadId && !mock.missingMessage)
          threads.push({ threadId, title: args.title, environmentId: env, projectId, status: "idle" })
        if (!mock.missingMessage) messages.push({
          role: "user", text: args.message, attachments: mock.includeAttachments ? args.attachments : undefined,
        })
        save()
        if (mock.dropResponse) return response.destroy()
        return result({ threadId, messageId: "msg", projectId })
      }
      default: return json({ error: "unknown tool" }, 400)
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => { server.close() })
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  origin = "http://127.0.0.1:" + address.port
  writeFileSync(join(home, "environment-id"), env)
  writeFileSync(join(home, "server-runtime.json"), JSON.stringify({ origin }))

  const headers = { host: "127.0.0.1", origin: root }
  const auth = async (status = 200) => {
    const start = await app.request(root + "/api/t3/attachments/authorize", { method: "POST", headers })
    assert.equal(start.status, 303, await start.text())
    const url = new URL(start.headers.get("location")!)
    assert.equal(url.origin, origin)
    assert.equal(url.searchParams.get("code_challenge_method"), "S256")
    challenge = url.searchParams.get("code_challenge")!
    const query = new URLSearchParams({ code: "local-code", state: url.searchParams.get("state")!, iss: origin })
    const complete = () => app.request(callback + "?" + query, { headers })
    assert.equal((await app.request(callback + "?state=invalid", { headers })).status, 422)
    const response = await complete()
    const text = await response.text()
    assert.equal(response.status, status, text)
    assert.doesNotMatch(text, /only-for-this-mock|local-code|\/upload\//)
    assert.equal((await complete()).status, 422)
  }
  const project = saveProject(c, { name: "隔离项目", kind: "code", localPath: dir })
  async function addImage(bytes = png) {
    const res = await upload(bytes)
    assert.equal(res.status, 201)
    const { url } = await res.json()
    return createCanvasImage(c, { projectId: project.id, url, x: 20, y: 20 })
  }
  const images: Awaited<ReturnType<typeof addImage>>[] = []
  for (let i = 0; i < count; i++) images.push(await addImage(i === 1 ? gif : png))
  const inline = await addImage()
  const ids = images.map((item) => item.id)
  const parent = createNode(c, {
    projectId: project.id, nodeKind: "requirement", title: "上游需求", imageIds: ids,
    bodyMd: "先参考图 2，再看图1。![正文](" + inline.url + ")",
  })
  const task = derive(c, parent.id, { title: "演练" }, true)
  const setImages = (imageIds: string[]) =>
    updateNode(c, parent.id, { imageIds, expectedBodyRevision: node(db, parent.id).bodyRevision })
  const preview = (streamId = task.streamId!) => previewHandoff(db, task.id, streamId)
  async function action(op: string, input: object, status = 200, stream = task.streamId!) {
    const response = await req("POST", "/streams/" + stream + "/" + op, input, status)
    assert.doesNotMatch(JSON.stringify(response), /only-for-this-mock|local-code|\/upload\//)
    return response.links?.find((link: { streamId: string }) => link.streamId === stream) ?? response.error
  }
  const dispatch = (options: object = {}) => action("dispatch", {
    expectedVersion: preview().version, retry: preview().mode === "retry" || undefined, ...options,
  })
  const send = (status = 200) => action("send", { message: "继续", expectedVersion: preview().version }, status)
  return { ...work, mock, auth, task, parent, project, images, ids, inline, preview, setImages, addImage, action, dispatch, send }
}

it("OAuth 一次性回调、PKCE、操作权限、授权撤销与缺少工具均不泄露凭据或发送文字", async (t) => {
  const { req, mock, auth, db, dispatch } = await fixture(t)
  await auth()
  assert.deepEqual(await req("GET", "/t3/attachments/status"), { authorized: true })
  mock.revoked = true
  assert.match((await dispatch()).lastError, /授权/)
  assert.equal((await req("GET", "/t3/attachments/status")).authorized, false)
  mock.revoked = false
  mock.scope = "orchestration:read"
  await auth(422)
  assert.equal((await req("GET", "/t3/attachments/status")).authorized, false)
  mock.scope += " orchestration:operate"
  await auth()
  mock.missingTool = "t3_thread_launch"
  assert.match((await dispatch()).lastError, /工具/)
  assert.equal(mock.prepared.length, 0)
  assert.equal(mock.writes.length, 0)
  assert.doesNotMatch(JSON.stringify(db.prepare("SELECT payload_json FROM activity_events").all()), /only-for-this-mock|local-code/)
})

it("主线及批次按直属需求顺序首发，续发只用原会话且重新读取顺序，保留工作树与主控", async (t) => {
  const { c, task, db, dir, mock, auth, images, ids, inline, preview, setImages, action, dispatch, send } = await fixture(t)
  execFileSync("git", ["-C", dir, "update-ref", "refs/remotes/origin/main", "HEAD"])
  await auth()
  db.prepare("UPDATE canvas_images SET archived_at='removed' WHERE id=?").run(ids[0])
  const before = preview()
  assert.deepEqual(before.images.map((item) => item.id), ids)
  assert.equal(before.images[0].archivedAt, "removed")
  assert.deepEqual(before.media.map((item) => item.url), [inline.url])
  const engine = T3_ENGINE_PRESETS[1].engine
  const link = await dispatch({ engine, branch: "feature/ui", baseRef: "origin/main" })
  assert.equal(link.lastError, null)
  assert.deepEqual(mock.uploaded, [png, gif])
  const launch = mock.writes[0]
  assert.deepEqual(launch.workspaceStrategy, { type: "worktree", baseRef: "origin/main", branch: "feature/ui", startFromOrigin: false })
  assert.deepEqual(launch.modelSelection, { instanceId: "antigravity", model: engine.model, options: { thought_level: "high" } })
  assert.equal(launch.clientRequestId, link.dispatchCode)
  assert.match(launch.message, /^仅本次用多 agent 模式/)
  assert.match(launch.message, /按附件顺序编号/)
  assert.ok(!launch.message.includes(images[0].url))
  assert.deepEqual(launch.attachments.map((item: { name: string }) => item.name), ["图 1.png", "图 2.gif"])
  // A follow-up targets the existing thread even after its launch ref disappears.
  execFileSync("git", ["-C", dir, "update-ref", "-d", "refs/remotes/origin/main"])
  setImages(ids.toReversed())
  const follow = await send()
  assert.equal(follow.t3ThreadId, link.t3ThreadId)
  assert.deepEqual(mock.uploaded, [png, gif, gif, png])
  const next = mock.writes[1]
  assert.equal(next.threadId, link.t3ThreadId)
  assert.ok(next.message.startsWith(imageMarker(next.clientRequestId)))
  assert.deepEqual(next.attachments.map((item: { id: string }) => item.id), ["pending-3", "pending-4"])
  const batch = createBatch(c, task.id, { title: "单独执行", required: true }).streams[1]
  await action("dispatch", { expectedVersion: preview(batch.id).version, worktree: false }, 200, batch.id)
  assert.deepEqual(mock.writes[2].workspaceStrategy, { type: "root" })
  assert.deepEqual(mock.uploaded.slice(-2), [gif, png])
})

it("带图新建工作树时先验证提交，错误起点和无效重试都不准备附件，修正后沿用原编号", async (t) => {
  const { auth, dir, dispatch, mock } = await fixture(t)
  await auth()
  const other = join(dir, "other")
  initRepository(other, "other-only")
  mock.trackedFolders = [{ path: other }]
  const first = await dispatch({ baseRef: "refs/heads/not..valid" })
  assert.match(first.lastError, /工作树起点/)
  assert.match((await dispatch({ baseRef: "other-only" })).lastError, /工作树起点/)
  assert.match((await dispatch({ baseRef: "HEAD^{tree}" })).lastError, /工作树起点/)
  assert.deepEqual(mock.prepared, [])
  assert.deepEqual(mock.uploaded, [])
  assert.deepEqual(mock.writes, [])
  const retry = await dispatch({ baseRef: "refs/heads/main" })
  assert.equal(retry.lastError, null)
  assert.equal(retry.dispatchCode, first.dispatchCode)
  assert.equal(mock.writes.length, 1)
  assert.equal(mock.writes[0].workspaceStrategy.baseRef, "refs/heads/main")
  assert.deepEqual(mock.uploaded, [png, gif])
})

it("多仓项目只查已核实的本机跟踪目录，不借用父仓库或未登记仓库的起点", async (t) => {
  const { auth, dir, dispatch, mock } = await fixture(t, { repository: false })
  await auth()
  const first = join(dir, "one")
  const second = join(dir, "two")
  initRepository(first)
  initRepository(second, "feature/local")
  const subdirectory = join(first, "nested")
  mkdirSync(subdirectory)
  mock.trackedFolders = [{ path: subdirectory }]
  assert.match((await dispatch()).lastError, /工作树起点/)
  mock.trackedFolders = [{ path: first }]
  assert.match((await dispatch({ baseRef: "feature/local" })).lastError, /工作树起点/)
  mock.trackedFolders.push({ path: second })
  mock.projectEnvironment = "elsewhere"
  assert.match((await dispatch()).lastError, /项目/)
  assert.deepEqual(mock.prepared, [])
  assert.deepEqual(mock.uploaded, [])
  assert.deepEqual(mock.writes, [])
  mock.projectEnvironment = env
  assert.equal((await dispatch()).lastError, null)
  assert.equal(mock.writes[0].workspaceStrategy.baseRef, "feature/local")
  assert.deepEqual(mock.uploaded, [png, gif])
})

it("非 Git 目录仍可原地派发和续发图片", async (t) => {
  const { auth, dispatch, send, mock } = await fixture(t, { repository: false })
  await auth()
  const link = await dispatch({ worktree: false })
  assert.deepEqual(mock.writes[0].workspaceStrategy, { type: "root" })
  assert.equal((await send()).t3ThreadId, link.t3ThreadId)
  assert.deepEqual(mock.uploaded, [png, gif, png, gif])
})

it("变更首图、末图、顺序、可用性后原版本作废，省略版本不得发送有图请求", async (t) => {
  const { action, mock, db, mediaDir, images, ids, preview, setImages } = await fixture(t)
  const stale = async (old: HandoffPreview) => {
    const error = await action("dispatch", { expectedVersion: old.version }, 409)
    assert.equal(error.code, "revision_conflict")
  }
  const first = preview()
  setImages(ids.toReversed())
  await stale(first)
  const second = preview()
  setImages([])
  await stale(second)
  const third = preview()
  setImages(ids)
  await stale(third)
  await action("dispatch", {}, 409)
  const fourth = preview()
  db.prepare("UPDATE canvas_images SET x=10,layout_revision=layout_revision+1 WHERE id=?").run(ids[0])
  assert.equal(preview().version, fourth.version)
  renameSync(join(mediaDir, images[1].url.split("/").at(-1) + ".gif"), join(mediaDir, "missing"))
  await stale(fourth)
  const missing = preview()
  assert.equal(missing.images[1].available, false)
  const link = await action("dispatch", { expectedVersion: missing.version })
  assert.match(link.lastError, /图 2/)
  assert.equal(mock.prepared.length, 0)
  assert.equal(mock.writes.length, 0)
})

it("原地转 Task 使用自身关联，不取旁支或提案，预览不返回图片路径", async (t) => {
  const { db, c, project, ids, inline, mediaDir, mock, auth, action, parent, preview } = await fixture(t)
  await auth()
  const source = createNode(c, { title: "原地转换", projectId: project.id, nodeKind: "requirement", imageIds: [inline.id] })
  const converted = convertNode(c, source.id, {
    fromKind: "requirement", toKind: "task", space: project.id, expectedBodyRevision: source.bodyRevision,
  })
  const self = previewHandoff(db, converted.id)
  assert.equal(self.imageSource.kind, "task")
  assert.deepEqual(self.images.map((image) => image.id), [inline.id])
  assert.doesNotMatch(JSON.stringify(self), new RegExp(mediaDir))
  assert.deepEqual(preview().images.map((image) => image.id), ids)
  await action("dispatch", { expectedVersion: self.version }, 200, converted.streamId!)
  assert.deepEqual(mock.uploaded, [png])
  convertNode(c, parent.id, {
    fromKind: "requirement", toKind: "proposal", space: project.id, expectedBodyRevision: parent.bodyRevision,
  })
  assert.deepEqual(preview().images, [])
})

it("按最终全文和附件数量检查边界，超限在上传第一张图前停止", async (t) => {
  const { db, mock, auth, preview, action, dispatch, setImages, ids } = await fixture(t, { count: 9 })
  await auth()
  assert.match((await dispatch()).lastError, /8 张/)
  setImages(ids.slice(0, 8))
  const chars = (p: HandoffPreview) => T3_IMAGE_MESSAGE_LIMIT - handoff(db, p, "x").length + 1
  assert.match((await dispatch({ message: "x".repeat(chars(preview()) + 1) })).lastError, /120,000/)
  assert.equal(mock.prepared.length, 0)
  assert.equal((await dispatch({ message: "x".repeat(chars(preview())) })).lastError, null)
  assert.equal(mock.prepared.length, 8)
  assert.equal(mock.writes[0].message.length, T3_IMAGE_MESSAGE_LIMIT)
  const extra = imageMarker("0".repeat(36)).length + 2
  await action("send", { expectedVersion: preview().version, message: "x".repeat(chars(preview()) - extra + 1) }, 409)
  assert.equal(mock.prepared.length, 8)
  await action("send", { expectedVersion: preview().version, message: "x".repeat(chars(preview()) - extra) })
  assert.equal(mock.writes[1].message.length, T3_IMAGE_MESSAGE_LIMIT)
})

it("首张上传前核实环境、目录、原会话及忙碌状态，首发重试沿用派发编号", async (t) => {
  const { mock, auth, dispatch, send, dir } = await fixture(t)
  await auth()
  mock.environment = "elsewhere"
  const first = await dispatch()
  assert.match(first.lastError, /环境/)
  mock.environment = env
  mock.directory = join(dir, "userdata")
  assert.match((await dispatch()).lastError, /目录/)
  assert.equal(mock.prepared.length, 0)
  mock.directory = dir
  const link = await dispatch()
  assert.equal(link.dispatchCode, first.dispatchCode)
  mock.busy = true
  assert.match((await send(409)).message, /运行结束/)
  mock.busy = false
  mock.wrongThread = true
  assert.match((await send(409)).message, /会话/)
  assert.equal(mock.prepared.length, 2)
  assert.equal(mock.writes.length, 1)
})

it("拒绝异源和重定向，第二张失败、换序、目标变化或权限撤销后均不发送", async (t) => {
  const { mock, db, ids, auth, dispatch, setImages, images, mediaDir, dir } = await fixture(t)
  await auth()
  mock.badUrl = true
  assert.match((await dispatch()).lastError, /地址/)
  assert.equal(mock.uploaded.length, 0)
  mock.badUrl = false
  mock.redirectUpload = true
  assert.ok((await dispatch()).lastError)
  assert.equal(mock.redirected, 0)
  mock.redirectUpload = false
  mock.failUpload = mock.uploaded.length + 2
  assert.match((await dispatch()).lastError, /图 2/)
  mock.afterUpload = () => {
    setImages(ids.toReversed())
    mock.afterUpload = () => {}
  }
  assert.match((await dispatch()).lastError, /已变更/)
  mock.afterUpload = () => { mock.directory = mediaDir }
  assert.match((await dispatch()).lastError, /目录/)
  assert.equal(mock.discarded.length, mock.prepared.length)
  mock.directory = dir
  mock.afterUpload = () => { mock.revoked = true }
  assert.match((await dispatch()).lastError, /授权/)
  assert.equal(mock.writes.length, 0)
  assert.deepEqual(readFileSync(join(mediaDir, images[0].url.split("/").at(-1) + ".png")), png)
  assert.doesNotMatch(JSON.stringify(db.prepare("SELECT payload_json FROM activity_events").all()), /only-for-this-mock|\/upload\//)
})

it("续发超时仅查到文字时持续待核对，只有用户确认当前编号才记为送达，不改阶段或重发", async (t) => {
  const { mock, db, task, auth, preview, action, dispatch, send, setImages } = await fixture(t)
  await auth()
  await dispatch()
  const before = preview()
  mock.dropResponse = true
  const failure = await send(409)
  const { clientRequestId } = mock.writes[1]
  assert.equal(failure.code, "t3_delivery_unknown")
  assert.ok(failure.message.includes(clientRequestId))
  assert.equal(preview().pendingRequestId, clientRequestId)
  setImages([])
  assert.equal(preview().pendingImageCount, 2)
  assert.equal(preview().mode, "sync")
  const confirm = { confirmImageReceipt: true, clientRequestId }
  const background = context(db, { actorKind: "bridge", actorId: "t3", source: "t3-cli" })
  await operateT3(background, task.streamId!, { type: "sync" })
  await assert.rejects(operateT3(background, task.streamId!, {
    type: "sync", confirmedRequestId: clientRequestId,
  }), /用户确认/)
  assert.match((await action("sync", {})).lastError, /结果未知/)
  await action("sync", { clientRequestId }, 422)
  await action("sync", { ...confirm, confirmImageReceipt: false }, 422)
  await action("sync", { ...confirm, clientRequestId: clientRequestId + " " }, 422)
  mock.threads[0].environmentId = "another-environment"
  mock.save()
  await action("sync", confirm, 409)
  mock.threads[0].environmentId = env
  mock.save()
  await action("send", { message: "再发" }, 409)
  await action("dispatch", { retry: true }, 409)
  assert.equal(preview().pendingRequestId, clientRequestId)
  assert.equal((await action("sync", confirm)).lastError, null)
  assert.equal(preview().pendingRequestId, null)
  assert.equal(preview().pendingImageCount, null)
  assert.equal(preview().mode, "send")
  assert.deepEqual(preview().stream, before.stream)
  await action("sync", confirm, 409)
  const events = db.prepare("SELECT actor_kind,payload_json FROM activity_events WHERE type='t3.send'").all()
  assert.equal(events.length, 1)
  assert.equal(events[0].actor_kind, "human")
  assert.equal(JSON.parse(String(events[0].payload_json)).clientRequestId, clientRequestId)
  assert.equal(mock.writes.length, 2)
  assert.equal(mock.uploaded.length, 4)
})

it("响应丢失时查回首发和有序附件，人工确认不能跳过原用户消息、附件顺序或请求编号校验", async (t) => {
  const { mock, db, task, auth, preview, action, dispatch, send, setImages } = await fixture(t)
  await auth()
  mock.dropResponse = true
  const launch = await dispatch()
  assert.equal(launch.t3ThreadId, mock.threads[0].threadId)
  assert.equal(launch.lastError, null)
  mock.includeAttachments = true
  const sent = await send()
  assert.equal(sent.lastError, null)
  assert.equal(mock.discarded.length, 0)
  mock.missingMessage = true
  const failure = await send(409)
  const lost = mock.writes.at(-1)!
  const confirm = { confirmImageReceipt: true, clientRequestId: lost.clientRequestId }
  assert.ok(failure.message.includes(lost.clientRequestId))
  setImages([])
  assert.equal(preview().mode, "sync")
  assert.equal(preview().pendingRequestId, lost.clientRequestId)
  await action("send", { message: "再发" }, 409)
  await action("dispatch", { retry: true }, 409)
  await action("sync", confirm, 409)
  mock.messages.push({ role: "assistant", text: lost.message })
  mock.messages.push({ role: "user", text: "引用 " + lost.message })
  mock.save()
  assert.match((await action("sync", {})).lastError, /结果未知/)
  await action("sync", confirm, 409)
  mock.messages.push({ role: "user", text: lost.message, attachments: [...lost.attachments].reverse() })
  mock.save()
  assert.match((await action("sync", {})).lastError, /结果未知/)
  await action("sync", confirm, 409)
  mock.messages.at(-1)!.attachments = []
  mock.save()
  await action("sync", confirm, 409)
  mock.messages.at(-1)!.attachments = undefined
  mock.save()
  await action("sync", { ...confirm, clientRequestId: mock.writes[1].clientRequestId }, 409)
  assert.equal(preview().pendingRequestId, lost.clientRequestId)
  mock.messages.at(-1)!.attachments = lost.attachments
  mock.save()
  assert.equal((await action("sync", {})).lastError, null)
  assert.equal(preview().mode, "send")
  await action("sync", {})
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activity_events WHERE type='t3.send' AND stream_id=?")
    .get(task.streamId!)?.n, 2)
  assert.equal(mock.writes.length, 3)
  assert.equal(mock.uploaded.length, 6)
})

it("未能确认首发时保留原编号并禁止重试派发，晚到的会话可以只读查回", async (t) => {
  const { mock, auth, dispatch, preview, action } = await fixture(t)
  await auth()
  mock.dropResponse = mock.missingMessage = true
  const original = await dispatch()
  assert.match(original.lastError, /结果未知/)
  assert.equal(preview().mode, "sync")
  assert.equal(preview().pendingRequestId, original.dispatchCode)
  assert.equal(preview().pendingImageCount, null)
  await action("dispatch", { retry: true, expectedVersion: preview().version }, 409)
  assert.match((await action("sync", {})).lastError, /结果未知/)
  mock.threads.push({ threadId: "late", title: mock.writes[0].title, environmentId: env, projectId, status: "idle" })
  mock.save()
  assert.equal((await action("sync", {})).t3ThreadId, "late")
  assert.equal(preview().pendingRequestId, null)
  assert.equal(mock.writes.length, 1)
  assert.equal(mock.uploaded.length, 2)
})

it("同一预览并发确认也只启动一次，不接受派发中或续发后的旧版本", async (t) => {
  const { preview, action, auth, mock } = await fixture(t)
  await auth()
  const first = { expectedVersion: preview().version }
  const requests = await Promise.all([action("dispatch", first), action("dispatch", first, 409)])
  assert.ok(requests[0].t3ThreadId)
  await action("dispatch", first, 409)
  const next = { expectedVersion: preview().version, message: "继续" }
  await Promise.all([action("send", next), action("send", next, 409)])
  await action("send", next, 409)
  assert.equal(mock.writes.length, 2)
  assert.equal(mock.uploaded.length, 4)
})

it("明确拒绝后才允许重试，重试若查到原编号就只关联，不再准备图片", async (t) => {
  const { mock, auth, dispatch, preview } = await fixture(t)
  await auth()
  mock.reject = true
  const first = await dispatch()
  assert.match(first.lastError, /拒绝/)
  assert.equal(mock.discarded.length, 2)
  assert.equal(preview().mode, "retry")
  mock.threads.push({ threadId: "found", title: mock.writes[0].title, environmentId: env, projectId, status: "idle" })
  mock.save()
  const link = await dispatch({ baseRef: "refs/heads/not..valid" })
  assert.equal(link.t3ThreadId, "found")
  assert.equal(link.dispatchBaseRef, "HEAD")
  assert.equal(mock.writes.length, 1)
  assert.equal(mock.prepared.length, 2)
})

it("派发窗口展示编号和归档状态，在新标签授权，过期预览不发送，续发超时可人工核对原图", async (t) => {
  const { dir, db, task, mock, ids, images, setImages, preview } = await fixture(t)
  const web = join(workspace, "apps/web")
  const vite = createRequire(join(web, "package.json"))("vite")
  const output = join(dir, "test-web")
  await vite.build({ root: web, logLevel: "silent", build: { outDir: output } })
  db.prepare("UPDATE canvas_images SET archived_at='removed' WHERE id=?").run(ids[1])
  const server = listen(db, 0, output)
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const browser = await chromium.launch()
  t.after(async () => {
    await browser.close()
    server.close()
  })
  const page = await browser.newPage({ baseURL: root + ":" + address.port, reducedMotion: "reduce" })
  page.setDefaultTimeout(15000)
  await page.goto("/board")
  const open = page.getByRole("button", { name: "发送到 T3 · " + task.title, exact: true })
  await open.click()
  const dialog = page.getByRole("dialog", { name: "确认派发到 T3" })
  const submit = dialog.getByRole("button", { name: "用 Codex 派发" })
  await dialog.getByText("已从画布移除", { exact: true }).waitFor()
  await dialog.getByText(/Settings → Sharing & access.*Sign-in code/).waitFor()
  assert.ok(await submit.isDisabled())
  for (const [index, image] of images.entries()) {
    const img = dialog.getByRole("img", { name: "图 " + (index + 1), exact: true })
    assert.equal(await img.getAttribute("src"), image.url)
    await img.evaluate((element: HTMLImageElement) => element.decode())
  }
  const opened = page.context().waitForEvent("page")
  await dialog.getByRole("button", { name: "授权本机 T3" }).click()
  const consent = await opened
  await consent.getByText(/已授权 Remy 发送图片/).waitFor()
  await consent.close()
  if (await submit.isDisabled())
    await dialog.getByRole("button", { name: "检查授权" }).click()
  await dialog.getByText(/已授权本机 T3/).waitFor()
  assert.deepEqual(mock.writes, [])
  setImages(ids.toReversed())
  await submit.click()
  await dialog.getByRole("button", { name: "刷新预览" }).click()
  assert.deepEqual(mock.prepared, [])
  await dialog.getByText(/已授权本机 T3/).waitFor()
  await submit.click()
  await dialog.waitFor({ state: "hidden" })
  assert.deepEqual(mock.uploaded, [gif, png])
  mock.dropResponse = true
  await open.click()
  const follow = page.getByRole("dialog", { name: "续发到 T3" })
  await follow.getByRole("button", { name: "发送", exact: true }).click()
  const check = page.getByRole("dialog", { name: "核对 T3 会话" })
  await check.getByText(/不会验收或推进看板阶段/).waitFor()
  const { clientRequestId } = mock.writes[1]
  assert.ok((await check.innerText()).includes(clientRequestId))
  assert.equal(await check.getByRole("button", { name: "发送", exact: true }).count(), 0)
  setImages([])
  const rechecked = page.waitForResponse("**/api/streams/*/sync")
  await check.getByRole("button", { name: "重新核对", exact: true }).click()
  assert.deepEqual((await rechecked).request().postDataJSON(), {})
  const confirmed = page.waitForResponse("**/api/streams/*/sync")
  await check.getByRole("button", { name: "我已核对，确认收到 2 张图" }).click()
  assert.deepEqual((await confirmed).request().postDataJSON(), { confirmImageReceipt: true, clientRequestId })
  await check.waitFor({ state: "hidden" })
  assert.equal(preview().pendingRequestId, null)
  assert.equal(mock.writes.length, 2)
})
