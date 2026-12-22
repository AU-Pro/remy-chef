import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { it, type TestContext } from "node:test"
import { chromium } from "playwright"
import { openDatabase, root } from "../apps/server/src/db"
import { mediaDirectory } from "../apps/server/src/local"
import { saveProject } from "../apps/server/src/domain/layout"
import { context } from "../apps/server/src/domain/model"
import { createNode } from "../apps/server/src/domain/nodes"
import { createBatch } from "../apps/server/src/domain/t3"
import { createApp } from "../apps/server/src/routes/app"
import { listen } from "../apps/server/src/routes/listen"
import { snapshot } from "./support"

const hostile = '<img src="https://example.invalid/secret">\n[点击](javascript:alert(1))'
const thread = {
  threadId: "mcp:main",
  link: "https://app.t3.codes/threads/local/mcp%3Amain",
  projectId: "p1",
}
const output = {
  thread, error: null,
  messages: [
    { role: "user", runId: "secret", text: "第一行\n第二行", attachment: "hidden" },
    { role: "assistant", runId: "secret", text: hostile },
  ],
}

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "remy-read-thread 对话-"))
  const db = openDatabase(join(dir, "fixture.sqlite"))
  const app = createApp(db)
  const c = context(db)
  const project = saveProject(c, { name: "对话测试", kind: "code", t3ProjectId: "p1" })
  const task = createNode(c, { nodeKind: "task", projectId: project.id, title: "检查字段映射" })
  const batch = createBatch(c, task.id, { title: "导入适配器", required: true }).streams[1]
  const insert = db.prepare(`INSERT INTO t3_thread_links
    (id,stream_id,dispatch_project,dispatch_code,t3_thread_id,environment_id,deep_link,is_stage_writer,sync_state)
    VALUES(?,?,'p1',?,?,'local',?,1,'synced')`)
  insert.run("main", task.streamId!, "remy-main", "mcp:main", "t3code://threads/local/mcp%3Amain")
  insert.run("batch", batch.id, "remy-batch", "batch-thread", "t3code://threads/local/batch-thread")

  const bin = join(dir, "read-only.cjs")
  const calls = join(dir, "calls")
  const original = { REMY_T3_BIN: process.env.REMY_T3_BIN, T3CODE_HOME: process.env.T3CODE_HOME }
  process.env.REMY_T3_BIN = bin
  process.env.T3CODE_HOME = dir
  t.after(() => {
    db.close()
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    rmSync(dir, { recursive: true, force: true })
  })
  writeFileSync(bin, `#!${process.execPath}
    const fs = require("node:fs")
    const args = process.argv.slice(2)
    fs.appendFileSync(__dirname + "/calls", JSON.stringify(args) + "\\n")
    if (args[0] !== "thread" || args[1] !== "show" || fs.readFileSync(0, "utf8")) process.exit(1)
    const result = fs.readFileSync(__dirname + "/output", "utf8")
    if (result === "fail") {
      console.error("secret stderr")
      process.exit(1)
    }
    if (fs.existsSync(__dirname + "/detach")) {
      const db = new (require("node:sqlite").DatabaseSync)(__dirname + "/fixture.sqlite")
      db.exec("UPDATE t3_thread_links SET detached_at='now'")
      db.close()
    }
    process.stdout.write(result)
  `, { mode: 0o700 })
  const respond = (value: unknown) => writeFileSync(join(dir, "output"),
    typeof value === "string" ? value : JSON.stringify(value))
  respond(output)
  const path = (id = task.id, stream = task.streamId!) => "/api/tasks/" + id + "/streams/" + stream + "/messages"
  async function get(url: string, status = 200) {
    const response = await app.request("http://127.0.0.1" + url, { headers: { host: "127.0.0.1" } })
    assert.equal(response.status, status)
    assert.equal(response.headers.get("cache-control"), "no-store")
    const body = await response.json()
    if (status !== 200) {
      assert.deepEqual(Object.keys(body.error).sort(), ["code", "message"])
      assert.doesNotMatch(JSON.stringify(body), /secret|mcp:main|example.invalid/)
    }
    return body
  }
  const commands = () => existsSync(calls)
    ? readFileSync(calls, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    : []
  return { db, c, task, batch, dir, commands, respond, path, get }
}

it("对话只返回最近的有序纯文本，主线和批次分别按本地绑定读取，不写入数据库", async (t) => {
  const { db, task, batch, commands, respond, path, get } = fixture(t)
  const before = snapshot(db)
  assert.deepEqual(await get(path()), {
    messages: [{ role: "user", text: "第一行\n第二行" }, { role: "assistant", text: hostile }],
  })
  const messages = Array.from({ length: 105 }, (_, i) => ({ role: "assistant", text: String(i) }))
  respond({ ...output, messages })
  for (const limit of [20, 50, 100]) {
    assert.deepEqual(await get(path() + "?limit=" + limit), { messages: messages.slice(-limit) })
  }
  respond({ thread: { threadId: "batch-thread", projectId: "p1", environmentId: "local" }, messages: [], error: null })
  assert.deepEqual(await get(path(task.id, batch.id)), { messages: [] })
  assert.deepEqual(commands(), [
    ...["20", "20", "50", "100"].map((limit) => ["thread", "show", "--messages", limit, "--json", "mcp:main"]),
    ["thread", "show", "--messages", "20", "--json", "batch-thread"],
  ])
  assert.deepEqual(snapshot(db), before)
})

it("拒绝指定线程、越权跨任务读取及归档、取消、解绑、非写入者和未确认绑定，不调用 CLI", async (t) => {
  const { db, c, task, commands, path, get } = fixture(t)
  const other = createNode(c, { nodeKind: "task", projectId: task.projectId, title: "其他任务" })
  await get(path(other.id), 404)
  await get(path(task.id, other.streamId!), 404)
  for (const query of ["limit=1", "limit=020", "limit=20&limit=50", "limit=50&threadId=other", "environmentId=other", "limit="]) {
    await get(path() + "?" + query, 422)
  }
  for (const [sql, status] of [
    ["UPDATE projects SET archived_at='now'", 404],
    ["UPDATE nodes SET archived_at='now'", 404],
    ["UPDATE task_work_streams SET cancelled_at='now'", 404],
    ["UPDATE t3_thread_links SET detached_at='now'", 404],
    ["UPDATE t3_thread_links SET is_stage_writer=0", 404],
    ["UPDATE t3_thread_links SET t3_thread_id=NULL", 409],
    ["UPDATE t3_thread_links SET environment_id=NULL", 409],
    ["UPDATE t3_thread_links SET t3_thread_id='--json' WHERE id='main'", 502],
  ] as const) {
    db.exec("SAVEPOINT check_binding")
    db.exec(sql)
    await get(path(), status)
    db.exec("ROLLBACK TO check_binding; RELEASE check_binding")
  }
  assert.deepEqual(commands(), [])
})

it("拒绝冒充会话、环境或项目及不完整响应，CLI 失败不回显正文或错误详情", async (t) => {
  const { db, respond, get, path, dir } = fixture(t)
  const before = snapshot(db)
  for (const change of [
    { threadId: "other" }, { link: null }, { link: "https://app.t3.codes/threads/other/mcp%3Amain" },
    { link: "https://app.t3.codes/threads/local/other" }, { environmentId: "other" },
    { link: "https://example.invalid/?" + thread.link }, { link: thread.link + "/other" },
    { projectId: "another" }, { environmentId: "local", link: "t3code://threads/other/mcp%3Amain" },
  ]) {
    respond({ ...output, thread: { ...thread, ...change } })
    await get(path(), 502)
  }
  for (const value of [
    "fail", "secret invalid JSON", { ...output, error: "secret" }, { ...output, messages: null },
    { ...output, messages: [{ role: "system", text: "secret" }] },
    { ...output, messages: [{ role: "assistant", text: { secret: true } }] },
  ]) {
    respond(value)
    await get(path(), 502)
  }
  assert.deepEqual(snapshot(db), before)
  writeFileSync(join(dir, "detach"), "")
  respond(output)
  await get(path(), 404)
})

it("只在点击后读取对话，可展开、刷新、查看更多和重试，关闭取消请求并归还焦点", async (t) => {
  const { db, task, batch, dir, commands, respond, path } = fixture(t)
  const web = join(root, "apps/web")
  const dist = join(dir, "dist")
  const vite = createRequire(join(web, "package.json"))("vite")
  await vite.build({ root: web, logLevel: "silent", build: { outDir: dist } })
  const server = listen(db, 0, dist)
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const browser = await chromium.launch()
  t.after(async () => {
    await browser.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const page = await browser.newPage({
    baseURL: "http://127.0.0.1:" + address.port, viewport: { width: 1440, height: 900 }, reducedMotion: "reduce",
  })
  page.setDefaultTimeout(6000)
  const requests: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname.endsWith("/messages") || url.hostname === "example.invalid") requests.push(url.pathname + url.search)
  })
  const handoff = "所属项目：对话测试\n\nRemy Task：检查字段映射\n" + "交接说明".repeat(200) + "\n交接末尾"
  const messages = [
    ...Array.from({ length: 98 }, (_, i) => ({ role: "assistant", runId: "run", text: "之前的消息 " + i })),
    { role: "user", runId: "run", text: handoff }, output.messages[1],
  ]
  respond({ ...output, messages })
  await page.goto("/board")
  await page.getByRole("button", { name: task.title, exact: true }).click()
  const log = page.getByRole("toolbar", { name: "详情操作" }).getByRole("button", { name: "执行日志" })
  await log.click()
  const panel = page.getByRole("dialog", { name: "执行日志" })
  await panel.getByRole("tab", { name: "T3 批次" }).click()
  const show = (name: string) => panel.getByRole("region", { name }).getByRole("button", { name: "查看对话" })
  const main = show("主线")
  await main.waitFor()
  assert.deepEqual(commands(), [])
  assert.deepEqual(requests, [])
  await main.click()
  const dialog = page.getByRole("dialog", { name: /T3 对话.*主线/ })
  const timeline = dialog.getByRole("region", { name: "对话记录" })
  await timeline.getByText(/javascript:alert/).waitFor()
  assert.deepEqual(requests, [path() + "?limit=20"])
  assert.equal(await timeline.locator("a,img,script").count(), 0)
  assert.equal(await timeline.getByRole("listitem").count(), 20)
  assert.ok(await timeline.evaluate((el) => el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1))
  assert.ok(await dialog.evaluate((el) => el.clientWidth > 600))
  assert.equal(await dialog.getByRole("link", { name: "打开 T3" }).getAttribute("href"), "t3code://threads/local/mcp%3Amain")
  assert.doesNotMatch(await timeline.innerText(), /交接末尾/)
  await dialog.getByRole("button", { name: "展开全文" }).click()
  assert.match(await timeline.innerText(), /交接末尾/)
  await dialog.getByRole("button", { name: "收起" }).click()
  for (const count of [50, 100]) {
    await dialog.getByRole("button", { name: "查看更多" }).click()
    await dialog.getByText("最近 " + count + " 条消息").waitFor()
    assert.equal(await timeline.getByRole("listitem").count(), count)
    assert.equal(await timeline.evaluate((el) => el.scrollTop), 0)
  }
  assert.equal(await dialog.getByRole("button", { name: "查看更多" }).count(), 0)
  await dialog.getByRole("button", { name: "回到最新" }).click()
  assert.ok(await timeline.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1))
  respond("fail")
  await dialog.getByRole("button", { name: "刷新" }).click()
  const retry = dialog.getByRole("button", { name: "重试" })
  await retry.waitFor()
  assert.doesNotMatch(await dialog.innerText(), /secret/)
  respond({ ...output, messages: [] })
  await retry.click()
  await dialog.getByText("暂无消息").waitFor()
  respond({ ...output, messages: [{ role: "assistant", text: "已刷新" }] })
  await dialog.getByRole("button", { name: "刷新" }).click()
  await dialog.getByText("已刷新").waitFor()
  assert.deepEqual(requests, [20, 50, 100, 100, 100, 100].map((limit) => path() + "?limit=" + limit))

  // Simulate a response which still resolves after abort, even after the batch is opened.
  await page.evaluate(() => {
    const original = window.fetch
    window.fetch = (url, init) => {
      if (!String(url).includes("/messages?")) return original(url, init)
      window.fetch = original
      init?.signal?.addEventListener("abort", () => { document.body.dataset.aborted = "yes" })
      return new Promise((resolve) => {
        window.addEventListener("deliver-late", () => resolve(Response.json({
          messages: [{ role: "assistant", text: "迟到的主线内容" }],
        })), { once: true })
      })
    }
  })
  await dialog.getByRole("button", { name: "刷新" }).click()
  await dialog.getByRole("status", { name: "正在读取对话" }).waitFor()
  await page.keyboard.press("Escape")
  await dialog.waitFor({ state: "hidden" })
  await page.waitForFunction(() => document.activeElement?.textContent === "查看对话")
  assert.equal(await main.evaluate((el) => document.activeElement === el), true)
  assert.equal(await page.locator("body").getAttribute("data-aborted"), "yes")
  await page.setViewportSize({ width: 390, height: 800 })
  await page.emulateMedia({ colorScheme: "dark" })
  respond({
    thread: { projectId: "p1", environmentId: "local", threadId: "batch-thread" }, error: null,
    messages: [{ role: "assistant", text: "批次内容" + "x".repeat(500) }],
  })
  await show(batch.title).click()
  const batchDialog = page.getByRole("dialog", { name: /T3 对话.*导入适配器/ })
  await batchDialog.getByText(/批次内容/).waitFor()
  await page.evaluate(() => window.dispatchEvent(new Event("deliver-late")))
  assert.doesNotMatch(await batchDialog.innerText(), /迟到的主线内容/)
  assert.equal(requests.at(-1), path(task.id, batch.id) + "?limit=20")
  assert.ok(await batchDialog.evaluate((el) => el.scrollWidth <= el.clientWidth &&
    el.getBoundingClientRect().right <= innerWidth && el.getBoundingClientRect().left >= 0))
  await page.keyboard.press("Escape")
  await show(batch.title).and(page.locator(":focus")).waitFor()
  await page.keyboard.press("Escape")
  await panel.waitFor({ state: "detached" })
  await log.and(page.locator(":focus")).waitFor()
  await page.keyboard.press("Escape")
  await page.locator("aside.inspector").waitFor({ state: "hidden" })
})

it("核对绑定后同时替换用户和助手原文中的图片文件路径，保留项目目录和普通路径", async (t) => {
  const { db, respond, path, get } = fixture(t)
  const mediaDir = mediaDirectory(db.location()!)
  const id = randomUUID()
  const url = "/api/media/" + id
  const file = join(mediaDir, id + ".webp")
  const other = join(mediaDir, "plan.md")
  respond({ ...output, messages: [
    { role: "user", text: url + " → " + file + " 和 file://" + file },
    { role: "assistant", text: "见 " + pathToFileURL(file).href + "，另见 " + other },
  ] })
  assert.deepEqual(await get(path()), { messages: [
    { role: "user", text: url + " → " + url + " 和 " + url },
    { role: "assistant", text: "见 " + url + "，另见 " + other },
  ] })
})
