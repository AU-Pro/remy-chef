import assert from "node:assert/strict"
import { once } from "node:events"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it, type TestContext } from "node:test"
import { chromium, type Browser } from "playwright"
import { T3_ENGINE_PRESETS, WORKFLOW_MODE_DIRECTIVES } from "../packages/shared/src"
import { openDatabase, root, withTransaction } from "../apps/server/src/db"
import { saveProject } from "../apps/server/src/domain/layout"
import { context, node, project } from "../apps/server/src/domain/model"
import { createNode, freeze, updateNode } from "../apps/server/src/domain/nodes"
import { transition } from "../apps/server/src/domain/stages"
import { createBatch, reportStage, taskExecution } from "../apps/server/src/domain/t3"
import { fakeAuth, fakeProjects } from "./t3-project-fixture"
import { listen } from "../apps/server/src/routes/listen"

describe("Task 执行面板", () => {
  let dist: string, browser: Browser
  before(async () => {
    dist = mkdtempSync(join(tmpdir(), "remy-execution-web-"))
    const web = join(root, "apps/web")
    const vite = createRequire(join(web, "package.json"))("vite")
    await vite.build({ root: web, logLevel: "silent", build: { outDir: dist } })
    browser = await chromium.launch()
  })
  after(async () => {
    await browser?.close()
    rmSync(dist, { recursive: true, force: true })
  })

  async function fixture(t: TestContext, configured = true) {
    const dir = mkdtempSync(join(tmpdir(), "remy-execution-"))
    const db = openDatabase(join(dir, "test.sqlite"))
    const registry = await fakeProjects(t, dir, "test")
    const fake = join(dir, "fake-t3.cjs")
    const previous = process.env.REMY_T3_BIN
    const previousHome = process.env.T3CODE_HOME
    process.env.REMY_T3_BIN = fake
    process.env.T3CODE_HOME = dir
    writeFileSync(fake, `#!${process.execPath}
      const fs = require("node:fs")
      ${fakeAuth}
      const command = process.argv[3]
      fs.appendFileSync(__dirname + "/commands", command + "\\n")
      if (command === "send") fs.writeFileSync(__dirname + "/recipient", process.argv.at(-2))
      const thread = { threadId: "work", environmentId: "test", branch: "example", latestRunId: "work-1",
        worktreePath: "/tmp/isolated/work", pendingRequestCount: 0,
        pullRequests: ["https://example.org/pull/7"] }
      if (command === "start") fs.writeFileSync(__dirname + "/args", JSON.stringify(process.argv))
      if (fs.existsSync(__dirname + "/args")) {
        const args = JSON.parse(fs.readFileSync(__dirname + "/args"))
        thread.projectId = args.at(-2)
        if (!args.includes("--worktree")) thread.worktreePath = null
      }
      if (command === "start" || command === "send") {
        fs.writeFileSync(__dirname + "/" + command, fs.readFileSync(0))
        if (fs.existsSync(__dirname + "/fail")) process.exit(1)
      }
      if (command === "show" && fs.existsSync(__dirname + "/offline")) process.exit(1)
      thread.status = fs.existsSync(__dirname + "/idle") ? "idle" : "waiting"
      console.log(JSON.stringify(command === "list" ? [] : { thread }))
    `, { mode: 0o700 })
    const c = context(db)
    const project = saveProject(c, { name: "本地验证", kind: "code", localPath: configured ? dir : null })
    const task = createNode(c, { nodeKind: "task", title: "核对导入结果", projectId: project.id })
    const server = listen(db, 0, dist)
    await once(server, "listening")
    const addr = server.address()
    assert.ok(addr && typeof addr !== "string")
    const page = await browser.newPage({
      baseURL: "http://127.0.0.1:" + addr.port,
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
    })
    t.after(async () => {
      await page.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      db.close()
      if (previous === undefined) delete process.env.REMY_T3_BIN
      else process.env.REMY_T3_BIN = previous
      if (previousHome === undefined) delete process.env.T3CODE_HOME
      else process.env.T3CODE_HOME = previousHome
      rmSync(dir, { recursive: true })
    })
    page.setDefaultTimeout(8000)
    await page.addInitScript(() => {
      window.open = (url) => {
        document.body.dataset.opened = String(url)
        return null
      }
    })
    const title = page.getByRole("button", { name: task.title, exact: true })
    const panel = page.getByRole("dialog", { name: "执行日志" })
    const tab = (name: string) => panel.getByRole("tab", { name })
    const log = page.getByRole("toolbar", { name: "详情操作" }).getByRole("button", { name: "执行日志" })
    return { page, panel, title, tab, log, c, db, task, dir, registry }
  }

  it("从工作空间下拉新建，再通过原菜单选目录，取消保留，切换或清空目录移除旧 ID", async (t) => {
    const { page, db, dir } = await fixture(t)
    await page.goto("/board")
    const filter = page.getByLabel("项目筛选", { exact: true })
    await filter.waitFor()
    assert.equal(await page.getByLabel("切换工作空间", { exact: true }).count(), 0)
    assert.equal(await page.getByRole("button", { name: "新建项目", exact: true }).count(), 0)
    const originalSpace = await page.evaluate(() => localStorage.getItem("remy.space"))
    const originalFilter = await filter.innerText()
    const option = page.getByRole("option", { name: "新建项目", exact: true })
    await filter.click()
    await option.waitFor()
    assert.deepEqual((await page.getByRole("option").allTextContents()).slice(0, 3), ["全部项目", "新建项目", "无项目"])
    const create = page.getByRole("dialog", { name: "新建项目" })
    await option.click()
    await create.getByRole("button", { name: "取消" }).click()
    await create.waitFor({ state: "hidden" })
    assert.equal(await filter.innerText(), originalFilter)
    await filter.click()
    await option.click()
    await create.getByRole("button", { name: "保存" }).click()
    assert.ok(await create.isVisible())
    await create.getByLabel("项目名").fill("只填名称")
    assert.equal(await create.getByLabel("T3 项目 ID").isVisible(), false)
    await create.getByRole("button", { name: "保存" }).click()
    await create.waitFor({ state: "hidden" })
    const saved = () => db.prepare("SELECT * FROM projects WHERE name='只填名称'").get()!
    assert.equal(saved().local_path, null)
    assert.equal(await filter.innerText(), "只填名称")
    assert.equal(await page.evaluate(() => localStorage.getItem("remy.space")), originalSpace)
    const open = async () => {
      await page.getByRole("button", { name: "项目操作" }).click()
      await page.getByRole("menuitem", { name: "新建项目" }).waitFor()
      await page.getByRole("menuitem", { name: "编辑项目" }).click()
    }
    await open()
    const edit = page.getByRole("dialog", { name: "编辑项目" })
    await edit.getByLabel("项目说明").fill("随卡片交给 T3")
    await edit.getByLabel("项目图标").fill("🍳")
    await edit.getByLabel("项目分类色").getByLabel("蓝色").click()
    await edit.getByText(T3_ENGINE_PRESETS[1].label, { exact: true }).click()
    const path = edit.getByLabel("本机目录")
    await path.fill("/tmp/old")
    await edit.getByRole("button", { name: "高级设置" }).click()
    const id = edit.getByLabel("T3 项目 ID")
    await id.fill("old")
    let directory: string | null = null
    await page.route("**/api/projects/pick-directory", (route) => route.fulfill({ json: { directory } }))
    const picker = edit.getByRole("button", { name: "选择目录" })
    await picker.click()
    await picker.click({ trial: true })
    assert.equal(await path.inputValue(), "/tmp/old")
    assert.equal(await id.inputValue(), "old")
    directory = dir
    await picker.click()
    await picker.click({ trial: true })
    assert.equal(await path.inputValue(), dir)
    assert.equal(await id.inputValue(), "")
    await id.fill("new")
    await edit.getByRole("button", { name: "保存" }).click()
    await edit.waitFor({ state: "hidden" })
    assert.equal(saved().description, "随卡片交给 T3")
    assert.equal(saved().local_path, dir)
    assert.equal(saved().t3_project_id, "new")
    await open()
    await edit.getByRole("button", { name: "清空目录" }).click()
    await edit.getByRole("button", { name: "保存" }).click()
    await edit.waitFor({ state: "hidden" })
    assert.equal(saved().local_path, null)
    assert.equal(saved().t3_project_id, null)
    assert.equal(saved().description, "随卡片交给 T3")
    assert.equal(saved().icon, "🍳")
    assert.equal(saved().identity_color, "blue")
    assert.deepEqual(JSON.parse(String(saved().default_t3_engine_json)), T3_ENGINE_PRESETS[1].engine)
  })

  it("补齐目录后显式确认注册，关闭工作树，换配置后续发仍锁定原会话", async (t) => {
    const { page, task, db, dir, registry } = await fixture(t, false)
    registry.projects = []
    await page.goto("/board")
    const launch = page.getByRole("button", { name: "发送到 T3 · " + task.title })
    await launch.click()
    const dialog = page.locator('[data-slot="dialog-content"][data-open]')
    await dialog.getByRole("button", { name: "编辑项目" }).click()
    await page.route("**/api/projects/pick-directory", (route) => route.fulfill({ json: { directory: dir } }))
    await dialog.getByRole("button", { name: "选择目录" }).click()
    await dialog.getByLabel("项目说明").fill("确保导入结果可追溯")
    await dialog.getByRole("button", { name: "保存并核对" }).click()
    await dialog.getByText("来自 Remy 个人工作看板").waitFor()
    await dialog.getByText(task.title, { exact: true }).waitFor()
    await dialog.getByText("确保导入结果可追溯").waitFor()
    await dialog.getByLabel("本次需求").fill("核对每行")
    await dialog.getByLabel("新分支名").fill("draft")
    await dialog.getByRole("checkbox", { name: "使用独立工作树" }).click()
    await dialog.getByText(/原项目目录直接执行/).waitFor()
    assert.equal(await dialog.getByLabel("工作树起点").count(), 0)
    await dialog.getByRole("button", { name: "用 Codex 派发" }).dblclick()
    const register = dialog.getByRole("button", { name: "注册并派发" })
    await register.waitFor()
    assert.ok((await dialog.getByRole("status").filter({ hasText: "尚未注册" }).innerText()).includes(realpathSync(dir)))
    assert.deepEqual(registry.commands, [])
    assert.equal(existsSync(join(dir, "start")), false)
    await register.click()
    await dialog.waitFor({ state: "hidden" })
    assert.equal(registry.commands.length, 1)
    const args = JSON.parse(readFileSync(join(dir, "args"), "utf8"))
    assert.equal(args.at(-2), registry.commands[0].projectId)
    assert.ok(!args.includes("--worktree") && !args.includes("--branch"))
    const body = readFileSync(join(dir, "start"), "utf8")
    assert.match(body, /本次需求：核对每行/)
    assert.match(body, /确保导入结果可追溯/)
    db.exec("UPDATE projects SET local_path=NULL,t3_project_id='changed-project'")
    await launch.click()
    await dialog.getByText(/项目配置已变更/).waitFor()
    await dialog.getByText(registry.commands[0].projectId, { exact: true }).waitFor()
    assert.equal(await dialog.getByRole("checkbox").count(), 0)
    assert.equal(await dialog.getByLabel("新分支名").count(), 0)
    assert.doesNotMatch(await dialog.innerText(), /changed-project/)
    await dialog.getByRole("button", { name: "发送", exact: true }).click()
    await dialog.waitFor({ state: "hidden" })
    assert.equal(readFileSync(join(dir, "recipient"), "utf8"), "work")
  })

  it("缺少项目目录时提供设置入口，读取出错后可在原位重试", async (t) => {
    const { page, panel, title, tab, log } = await fixture(t, false)
    await page.goto("/board")
    await title.click()
    await page.route("**/api/tasks/*/t3", (route) => route.fulfill({
      status: 503, json: { error: { code: "internal_error", message: "模拟读取失败" } },
    }))
    await log.click()
    await tab("T3 批次").click()
    const batches = panel.getByRole("tabpanel", { name: "T3 批次" })
    await batches.getByText("模拟读取失败").waitFor()
    await page.unroute("**/api/tasks/*/t3")
    await batches.getByRole("button", { name: "重试" }).click()
    await panel.getByText("需要配置 T3 项目").waitFor()
    assert.equal(await panel.getByRole("button", { name: "派发到 T3" }).count(), 0)
    await panel.getByRole("button", { name: "编辑项目" }).click()
    const settings = page.getByRole("dialog", { name: "编辑项目" })
    await settings.getByLabel("本机目录").waitFor()
    await page.keyboard.press("Escape")
    await settings.waitFor({ state: "hidden" })
    await panel.getByRole("button", { name: "编辑项目" }).and(page.locator(":focus")).waitFor()
  })

  it("长批次列表在日志内独立滚动，切换菜单和缩窄窗口后仍能操作末项", async (t) => {
    const { page, panel, tab, c, task, dir } = await fixture(t)
    for (let i = 1; i <= 10; i++) createBatch(c, task.id, { title: "校对第 " + i + " 章", required: false })
    await page.goto("/board")
    await page.getByRole("button", { name: "执行日志 · " + task.title }).click()
    const stages = tab("执行阶段")
    await stages.and(page.locator(":focus")).waitFor()
    await stages.press("ArrowDown")
    await tab("T3 批次").and(page.locator(":focus")).waitFor()
    await page.keyboard.press("Enter")
    const last = panel.getByRole("region", { name: "校对第 10 章" })
    const content = panel.getByRole("tabpanel", { name: "T3 批次" })
    await last.waitFor()
    for (const viewport of [{ width: 1440, height: 960 }, { width: 390, height: 580 }]) {
      await page.setViewportSize(viewport)
      await tab("执行阶段").click()
      await panel.getByRole("group", { name: "全部执行阶段" }).waitFor()
      const width = (await panel.getByRole("tabpanel", { name: "执行阶段" }).boundingBox())!.width
      await tab("T3 批次").click()
      await last.waitFor()
      assert.equal((await content.boundingBox())!.width, width)
      assert.ok(await content.evaluate((el) => el.clientHeight <= 680 && el.scrollHeight > el.clientHeight
        && el.scrollWidth <= el.clientWidth && el.scrollTop === 0))
      const menu = panel.getByRole("tablist")
      const before = await menu.boundingBox()
      const dispatch = last.getByRole("button", { name: "派发到 T3" })
      await dispatch.scrollIntoViewIfNeeded()
      assert.ok(await content.evaluate((el) => el.scrollTop > 0))
      assert.deepEqual(await menu.boundingBox(), before)
      await dispatch.click()
      const preview = page.getByRole("dialog", { name: "确认派发到 T3" })
      await preview.getByText(/仅此批次 · 校对第 10 章/).waitFor()
      await page.keyboard.press("Escape")
      await dispatch.and(page.locator(":focus")).waitFor()
    }
    assert.ok(!existsSync(join(dir, "commands")))
  })

  it("项目设置打开即显示自定义主控，取消、删除选项和恢复默认都不会回写旧草稿", async (t) => {
    const { page, task, c, db } = await fixture(t)
    const engine = {
      providerInstanceId: "team-local", model: "custom/model",
      options: [{ id: "effort", value: "medium" }, { id: "speed", value: "fast" }],
      workflowMode: "multi_agent" as const,
    }
    saveProject(c, { defaultT3Engine: engine }, task.projectId!)
    await page.goto("/board")
    const settings = page.getByRole("button", { name: "本地验证 · 项目设置" })
    const dialog = page.getByRole("dialog", { name: "编辑项目" })
    const save = dialog.getByRole("button", { name: "保存项目" })
    const provider = dialog.getByLabel("Provider", { exact: true })
    const model = dialog.getByLabel("模型", { exact: true })
    const mode = dialog.getByRole("checkbox", { name: "默认附加多 agent 模式指令" })
    const unset = dialog.getByRole("button", { name: "未设置 / 系统默认" })
    const checkFields = async () => {
      assert.equal(await provider.inputValue(), engine.providerInstanceId)
      assert.equal(await model.inputValue(), engine.model)
      assert.ok(await mode.isChecked())
      assert.equal(await dialog.getByText(WORKFLOW_MODE_DIRECTIVES.multi_agent, { exact: true }).count(), 0)
      for (const [index, option] of engine.options.entries()) {
        assert.equal(await dialog.getByLabel("选项名 " + (index + 1)).inputValue(), option.id)
        assert.equal(await dialog.getByLabel("选项值 " + (index + 1)).inputValue(), option.value)
      }
    }
    await settings.click()
    await checkFields()
    await provider.fill("discarded")
    await dialog.getByLabel("选项名 2").fill("token")
    await dialog.locator("button:disabled").filter({ hasText: "保存项目" }).waitFor()
    await dialog.getByRole("button", { name: "取消" }).click()
    await dialog.waitFor({ state: "detached" })
    assert.deepEqual(project(db, task.projectId!).defaultT3Engine, engine)
    await settings.click()
    await checkFields()
    await dialog.getByRole("button", { name: "删除模型选项 1" }).click()
    assert.equal(await dialog.getByLabel("选项名 1").inputValue(), "speed")
    assert.equal(await dialog.getByLabel("选项名 2").count(), 0)
    await save.click()
    await dialog.waitFor({ state: "detached" })
    assert.deepEqual(project(db, task.projectId!).defaultT3Engine, { ...engine, options: [engine.options[1]] })
    await settings.click()
    await unset.click()
    assert.equal(await provider.count(), 0)
    assert.equal(await mode.count(), 0)
    await save.click()
    await dialog.waitFor({ state: "detached" })
    assert.equal(project(db, task.projectId!).defaultT3Engine, null)
  })

  it("本次主控与项目默认分开保存，切换模式无需重新预览，只记住成功绑定的主控", async (t) => {
    const { page, task, c, db, dir } = await fixture(t)
    const [, neon, opus] = T3_ENGINE_PRESETS
    saveProject(c, { defaultT3Engine: opus.engine }, task.projectId!)
    let previews = 0
    page.on("request", (request) => {
      if (request.url().includes("/t3/preview")) previews++
    })
    await page.goto("/board")
    await page.getByRole("button", { name: "派发下一个" }).click()
    const dialog = page.locator('[data-slot="dialog-content"][data-open]')
    await dialog.getByRole("button", { name: "用 Opus 派发" }).waitFor()
    await dialog.getByText(neon.label, { exact: true }).click()
    const toggle = dialog.getByRole("checkbox", { name: WORKFLOW_MODE_DIRECTIVES.multi_agent })
    assert.ok(await toggle.isChecked())
    assert.equal(await dialog.getByText("未设置 / 系统默认").count(), 0)
    assert.equal(await dialog.getByText("默认附加多 agent 模式指令").count(), 0)
    await toggle.click()
    assert.equal(previews, 1)
    await dialog.getByRole("button", { name: "编辑项目" }).click()
    await dialog.getByText("自定义", { exact: true }).click()
    await dialog.getByLabel("选项名 1").fill("apiToken")
    const save = dialog.getByRole("button", { name: "保存并核对" })
    await dialog.locator("button[form=t3-project-settings]:disabled").waitFor()
    await dialog.getByRole("button", { name: "取消" }).click()
    await dialog.getByRole("button", { name: "编辑项目" }).click()
    await save.click()
    await dialog.getByRole("button", { name: "用 Neon 派发" }).click()
    await dialog.waitFor({ state: "hidden" })
    assert.deepEqual(project(db, task.projectId!).defaultT3Engine, opus.engine)
    const actual = { ...neon.engine, workflowMode: "inherit" }
    assert.deepEqual(taskExecution(db, task.id).links[0].dispatchEngine, actual)
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("remy.t3.lastEngine.v1")!)), actual)
    assert.ok(!readFileSync(join(dir, "start"), "utf8").includes(WORKFLOW_MODE_DIRECTIVES.multi_agent))
  })

  it("派发已拿到线程但同步中断时保留本机主控选择", async (t) => {
    const { page, db, task, dir } = await fixture(t)
    const [, neon, opus] = T3_ENGINE_PRESETS
    await page.addInitScript((engine) => localStorage.setItem("remy.t3.lastEngine.v1", JSON.stringify(engine)), neon.engine)
    await page.goto("/board")
    await page.getByRole("button", { name: "派发下一个" }).click()
    const dialog = page.getByRole("dialog", { name: "确认派发到 T3" })
    await dialog.getByRole("button", { name: "用 Neon 派发" }).waitFor()
    await dialog.getByText(opus.label, { exact: true }).click()
    writeFileSync(join(dir, "offline"), "")
    await dialog.getByRole("button", { name: "用 Opus 派发" }).click()
    await dialog.waitFor({ state: "hidden" })
    const link = taskExecution(db, task.id).links[0]
    assert.equal(link.t3ThreadId, "work")
    assert.equal(link.syncState, "stale")
    assert.ok(link.lastError)
    await page.getByText(link.lastError, { exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("remy.t3.lastEngine.v1")!)), neon.engine)
  })

  it("派发前核对范围与路径，按原编号重试，区分等待和漏报并向原会话续发", async (t) => {
    const { page, panel, title, tab, log, db, task, dir } = await fixture(t)
    await page.goto("/board")
    await title.click()
    await log.click()
    await tab("T3 批次").click()
    const dispatch = panel.getByRole("button", { name: "派发到 T3" })
    await dispatch.click()
    const dialog = page.getByRole("dialog", { name: "确认派发到 T3" })
    await dialog.getByText(dir, { exact: false }).waitFor()
    await dialog.getByText(/独立工作树/).waitFor()
    await dialog.getByRole("button", { name: "取消" }).click()
    assert.equal(existsSync(join(dir, "start")), false)
    await dispatch.click()
    await dialog.getByLabel("工作树起点", { exact: false }).fill("release")
    await dialog.getByLabel(/本次需求/).fill("只核对字段映射")
    writeFileSync(join(dir, "fail"), "")
    await dialog.getByRole("button", { name: /用 .+ 派发/ }).click()
    await panel.getByText("派发未确认").waitFor()
    const first = taskExecution(db, task.id).links[0]
    assert.ok(first.dispatchCode)
    assert.match(readFileSync(join(dir, "start"), "utf8"), /只核对字段映射/)
    rmSync(join(dir, "fail"))
    await panel.getByRole("button", { name: "重试派发" }).click()
    const retry = page.getByRole("dialog", { name: "核对并重试派发" })
    await retry.getByText(new RegExp(first.dispatchCode)).waitFor()
    assert.equal(await retry.getByLabel(/工作树起点/).inputValue(), "release")
    assert.equal(await retry.getByLabel(/本次需求/).inputValue(), "只核对字段映射")
    await retry.getByRole("button", { name: /用 .+ 重试/ }).click()
    await panel.getByText("T3 等待中").waitFor()
    assert.equal(taskExecution(db, task.id).links[0].dispatchCode, first.dispatchCode)
    const args: string[] = JSON.parse(readFileSync(join(dir, "args"), "utf8"))
    assert.equal(args.at(-2), "project-1")
    assert.equal(args[args.indexOf("--worktree") + 1], "release")
    assert.equal(args[args.indexOf("--branch") + 1], "remy/" + first.dispatchCode)
    assert.doesNotMatch(await panel.innerText(), /等你确认/)
    assert.match(await panel.innerText(), /isolated\/work/)
    assert.equal(await panel.getByRole("link", { name: "打开 T3" }).getAttribute("href"), "t3code://threads/test/work")
    assert.equal(await panel.getByRole("link", { name: /pull\/7/ }).getAttribute("rel"), "noopener noreferrer")
    writeFileSync(join(dir, "offline"), "")
    await panel.getByRole("button", { name: "同步", exact: true }).click()
    await panel.getByText("同步中断", { exact: true }).waitFor()
    assert.match(await panel.innerText(), /上次同步于/)
    assert.equal(taskExecution(db, task.id).stage, "clarify")
    rmSync(join(dir, "offline"))
    writeFileSync(join(dir, "idle"), "")
    await panel.getByRole("button", { name: "同步", exact: true }).click()
    await panel.getByRole("button", { name: "请 T3 补报" }).click()
    const follow = page.getByRole("dialog", { name: "请 T3 补报阶段" })
    const sent = page.waitForResponse((response) => response.url().endsWith("/send"))
    await follow.getByRole("button", { name: "发送" }).click()
    assert.ok((await sent).ok())
    assert.match(readFileSync(join(dir, "send"), "utf8"), /补报已完成的阶段/)
    await page.reload()
    await title.click({ modifiers: ["Meta"] })
    assert.equal(await page.locator("body").getAttribute("data-opened"), "t3code://threads/test/work")
    assert.equal(await page.getByRole("complementary", { name: "Task 详情" }).count(), 0)
    await page.setViewportSize({ width: 390, height: 800 })
    await page.emulateMedia({ colorScheme: "dark" })
    await title.click()
    await log.click()
    await tab("T3 批次").click()
    await panel.getByText("阶段待同步").waitFor()
    assert.ok(await panel.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return rect.x >= 0 && rect.right <= innerWidth && el.scrollWidth <= el.clientWidth
    }))
  })

  it("项目设置变更后，重试仍显示原派发项目并可更正工作树起点", async (t) => {
    const { page, panel, title, tab, log, db, task, dir } = await fixture(t)
    await page.goto("/board")
    await title.click()
    await log.click()
    await tab("T3 批次").click()
    await panel.getByRole("button", { name: "派发到 T3" }).click()
    const dialog = page.getByRole("dialog", { name: "确认派发到 T3" })
    await dialog.getByLabel(/工作树起点/).fill("orgin/main")
    writeFileSync(join(dir, "fail"), "")
    await dialog.getByRole("button", { name: /用 .+ 派发/ }).click()
    await panel.getByText("派发未确认").waitFor()
    const first = taskExecution(db, task.id).links[0]
    rmSync(join(dir, "fail"))
    db.prepare("UPDATE projects SET local_path=NULL,t3_project_id='another-project' WHERE id=?").run(task.projectId)
    await page.setViewportSize({ width: 390, height: 800 })
    await page.reload()
    await title.click()
    await log.click()
    await tab("T3 批次").click()
    await panel.getByRole("button", { name: "重试派发" }).click()
    const retry = page.getByRole("dialog", { name: "核对并重试派发" })
    await retry.getByText("原派发项目").waitFor()
    await retry.getByText(dir, { exact: false }).waitFor()
    assert.doesNotMatch(await retry.innerText(), /another-project/)
    assert.ok(await retry.evaluate((el) => el.scrollWidth <= el.clientWidth))
    const base = retry.getByLabel(/工作树起点/)
    assert.equal(await base.inputValue(), "orgin/main")
    await base.fill("--bad")
    await retry.getByRole("button", { name: /用 .+ 重试/ }).click()
    await retry.getByText(/请填写有效的分支/).waitFor()
    await base.fill("origin/main")
    await retry.getByRole("button", { name: /用 .+ 重试/ }).click()
    await panel.getByText("T3 等待中").waitFor()
    const corrected = taskExecution(db, task.id).links[0]
    assert.equal(corrected.dispatchCode, first.dispatchCode)
    assert.equal(corrected.dispatchProject, "project-1")
    assert.ok(corrected.dispatchDirectory?.endsWith(dir))
    assert.equal(corrected.dispatchBaseRef, "origin/main")
    const args: string[] = JSON.parse(readFileSync(join(dir, "args"), "utf8"))
    assert.equal(args.at(-2), "project-1")
    assert.equal(args[args.indexOf("--worktree") + 1], "origin/main")
  })

  it("按批次预览回报和证据，主线独立推进，只等待必需批次并保留人工验收", async (t) => {
    const { page, panel, title, tab, log, db, c, task } = await fixture(t)
    const batch = withTransaction(db, () => {
      for (let revision = 1; revision <= 4; revision++) {
        transition(c, task.streamId!, { action: "advance", expectedStageRevision: revision })
      }
      return createBatch(c, task.id, { title: "导入适配器", required: true }).streams[1]
    })
    const agent = context(db, { actorKind: "agent", actorId: "test", source: "test" })
    withTransaction(db, () => reportStage(agent, {
      taskId: task.id, streamId: batch.id, roundNo: 1, expectedStageRevision: 1,
      eventId: "mapping", toStage: "plan", summary: "已核对字段映射", evidence: { file: "mapping.csv" },
    }))
    await page.goto("/board")
    const preview = page.locator('[data-slot="hover-card-content"][data-open]')
    await title.hover()
    await preview.getByText("已核对字段映射").waitFor()
    assert.match(await preview.innerText(), /导入适配器/)
    await page.keyboard.press("Escape")
    await preview.waitFor({ state: "hidden" })
    await page.mouse.move(0, 0)
    await title.focus()
    await preview.waitFor()
    await page.keyboard.press("Escape")
    await preview.waitFor({ state: "hidden" })
    await title.press("Enter")
    await log.click()
    await tab("流转日志／追溯").click()
    await panel.getByText(/mapping\.csv/).waitFor()
    assert.match(await panel.innerText(), /T3 → Remy/)
    await tab("执行阶段").click()
    await panel.getByRole("button", { name: "推进至测试" }).click()
    const accept = panel.getByRole("button", { name: "推进至人工验收" })
    await accept.waitFor()
    assert.ok(await accept.isDisabled())
    const latest = taskExecution(db, task.id)
    assert.equal(latest.stage, "plan")
    assert.equal(latest.streams[0].stage, "testing")
    assert.equal(latest.streams[0].stageRevision, 6)
    await tab("T3 批次").click()
    await panel.getByRole("button", { name: "新建批次" }).click()
    const form = page.getByRole("dialog", { name: "新建批次" })
    await form.getByLabel("批次名称").fill("附加示例")
    await form.getByRole("combobox", { name: "验收要求" }).click()
    await page.getByRole("option", { name: "可选" }).click()
    await form.getByRole("button", { name: "创建批次" }).click()
    await panel.getByText("附加示例").waitFor()
    const row = panel.getByRole("region", { name: "导入适配器" })
    await row.getByRole("button", { name: "派发到 T3" }).click()
    const dispatch = page.getByRole("dialog", { name: "确认派发到 T3" })
    await dispatch.getByText(/仅此批次 · 导入适配器/).waitFor()
    await dispatch.getByRole("button", { name: "取消" }).click()
    for (const name of ["推进至方案评审", "推进至开发", "推进至代码评审", "推进至测试", "标记已交付"]) {
      await row.getByRole("button", { name }).click()
    }
    await row.getByText("已交付").waitFor()
    assert.equal(taskExecution(db, task.id).stage, "testing")
    await tab("执行阶段").click()
    await accept.click()
    await panel.getByRole("button", { name: "人工验收", exact: true }).click()
    await page.getByRole("alertdialog").getByRole("button", { name: "取消" }).click()
    assert.equal(taskExecution(db, task.id).stage, "human_accept")
  })
  it("编辑正文后立即点同步，预览与派发都使用刚输入的内容", async (t) => {
    const { page, title, dir } = await fixture(t)
    await page.goto("/board")
    await title.click()
    const editor = page.getByRole("complementary", { name: "Task 详情" })
    const revised = "先检查表头，再验证跨工作表的空值。"
    await editor.getByLabel("Markdown 正文").fill(revised)
    await editor.getByText("同步到 T3", { exact: true }).click()
    const preview = page.getByRole("dialog", { name: "确认派发到 T3" })
    await preview.getByText(revised, { exact: false }).waitFor()
    assert.ok(!existsSync(join(dir, "commands")))
    await preview.getByRole("button", { name: /用 .+ 派发/ }).click()
    await preview.waitFor({ state: "hidden" })
    assert.ok(readFileSync(join(dir, "start"), "utf8").includes(revised))
  })

  it("画布与看板按需核对主线，取消不执行，重复点击只派发一次，续发回到原会话", async (t) => {
    const { page, task, c, db, dir } = await fixture(t)
    const batch = createBatch(c, task.id, { title: "批次单独派发", required: true }).streams[1]
    db.prepare(`INSERT INTO t3_thread_links(id,stream_id,t3_thread_id,is_stage_writer,sync_state)
      VALUES('batch-link',?,'elsewhere',1,'synced')`).run(batch.id)
    const requests: string[] = []
    page.on("request", (r) => {
      if (/\/tasks\/.+\/t3/.test(r.url())) requests.push(r.url())
    })
    const launchName = "发送到 T3 · " + task.title
    const tile = page.locator(`.react-flow__node[data-id="${task.id}"] .flow-tile`)
    const launch = tile.getByRole("button", { name: launchName })
    const dialog = page.getByRole("dialog", { name: "确认派发到 T3" })
    await page.goto("/canvas")
    await launch.waitFor()
    assert.equal(requests.length, 0)
    assert.equal(await launch.evaluate((el) => getComputedStyle(el).opacity), "1")
    const box = (await launch.boundingBox())!
    await page.mouse.move(box.x + 3, box.y + 3)
    await page.mouse.down()
    await page.mouse.move(box.x + 140, box.y + 70, { steps: 8 })
    await page.mouse.up()
    assert.equal(node(db, task.id).layoutRevision, task.layoutRevision)
    assert.equal(await page.getByRole("dialog").count(), 0)
    await launch.click()
    await dialog.getByText(/批次单独派发/).waitFor()
    assert.equal(await page.locator(".canvas-inspector").count(), 0)
    assert.equal(await page.locator(".react-flow__node.selected").count(), 0)
    assert.equal(requests.length, 1)
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    assert.ok(!existsSync(join(dir, "commands")))

    const card = page.locator(`[data-slot=kanban-item][data-value="${task.id}"] .task-card`)
    const send = card.getByRole("button", { name: launchName })
    await page.goto("/board")
    await send.waitFor()
    assert.equal(await send.evaluate((el) => getComputedStyle(el).opacity), "1")
    await send.click()
    await dialog.getByText(dir).waitFor()
    assert.equal(await page.locator(".inspector").count(), 0)
    assert.equal(await page.locator('[data-slot="kanban"][data-dragging=true]').count(), 0)
    const confirm = dialog.getByRole("button", { name: /用 .+ 派发/ })
    await confirm.dblclick()
    await dialog.waitFor({ state: "hidden" })
    assert.equal(taskExecution(db, task.id).links[0].streamId, task.streamId)
    await page.goto("/canvas")
    await launch.press("Enter")
    const follow = page.getByRole("dialog", { name: "续发到 T3" })
    await follow.getByText("work", { exact: true }).waitFor()
    await follow.getByLabel("消息").fill("按新说明继续")
    await follow.getByRole("button", { name: "发送", exact: true }).click()
    await follow.waitFor({ state: "hidden" })
    assert.equal(readFileSync(join(dir, "recipient"), "utf8"), "work")
    assert.match(readFileSync(join(dir, "send"), "utf8"), /按新说明继续/)
    assert.deepEqual(readFileSync(join(dir, "commands"), "utf8").trim().split("\n"),
      ["list", "start", "show", "send", "show"])
  })

  it("快速双击解冻、保存配置或刷新预览都不会触发执行", async (t) => {
    const { page, task, c, dir } = await fixture(t)
    freeze(c, [task.id], false)
    const sends: string[] = []
    page.on("request", (request) => {
      if (/\/streams\/[^/]+\/(dispatch|send)$/.test(request.url())) sends.push(request.url())
    })
    await page.goto("/board")
    await page.getByRole("button", { name: "发送到 T3 · " + task.title, exact: true }).click()
    const dialog = page.locator('[data-slot="dialog-content"][data-open]')
    const confirm = dialog.getByRole("button", { name: /用 .+ 派发/ })
    async function clickTwice(label: string) {
      const before = sends.length
      const step = dialog.getByRole("button", { name: label })
      const box = await step.boundingBox()
      assert.ok(box)
      await step.click()
      // Reproduce two separate pointer clicks at the same physical location.
      await page.waitForTimeout(175)
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await confirm.click({ trial: true })
      assert.equal(sends.length, before)
      assert.ok(!existsSync(join(dir, "commands")))
    }
    await clickTwice("解冻并核对")
    await dialog.getByRole("button", { name: "编辑项目" }).click()
    await clickTwice("保存并核对")
    updateNode(c, task.id, { bodyMd: "校验所有工作表", expectedBodyRevision: task.bodyRevision })
    await confirm.click()
    await clickTwice("刷新预览")
    await dialog.getByText(/校验所有工作表/).waitFor()
    await confirm.click()
    await dialog.waitFor({ state: "hidden" })
    // One stale confirmation (409) and one deliberate dispatch.
    assert.equal(sends.length, 2)
    assert.equal(readFileSync(join(dir, "commands"), "utf8").trim(), "list\nstart\nshow")
  })

  it("目标版本保存失败先保留改动，重试成功后才能按新版本交接", async (t) => {
    const { page, title, task, c, db, dir } = await fixture(t)
    const panel = page.locator(".detail-subpanel[data-open]")
    updateNode(c, task.id, { targetVersion: "v1" })
    const path = "**/api/nodes/" + task.id
    await page.route(path, (route) => route.request().method() !== "PATCH" ? route.continue() :
      route.fulfill({ status: 503, json: { error: { code: "busy", message: "暂时无法保存目标版本" } } }))
    await page.goto("/board")
    await title.click()
    await page.getByRole("toolbar", { name: "详情操作" }).getByRole("button", { name: "属性" }).click()
    await panel.getByLabel("演进版本").fill("v2")
    await page.keyboard.press("Escape")
    await panel.waitFor({ state: "hidden" })
    await page.getByText("同步到 T3", { exact: true }).click()
    const dialog = page.locator('[data-slot="dialog-content"][data-open]')
    await dialog.getByText("暂时无法保存目标版本").waitFor()
    assert.equal(await dialog.getByRole("button", { name: /用 .+ 派发/ }).count(), 0)
    assert.equal(node(db, task.id).targetVersion, "v1")
    assert.ok(!existsSync(join(dir, "commands")))
    await page.unroute(path)
    await dialog.getByRole("button", { name: "重试" }).click()
    await dialog.getByRole("button", { name: /用 .+ 派发/ }).waitFor()
    assert.equal(node(db, task.id).targetVersion, "v2")
    await dialog.getByRole("button", { name: /用 .+ 派发/ }).click()
    await dialog.waitFor({ state: "hidden" })
    const input = readFileSync(join(dir, "start"), "utf8")
    assert.equal(node(db, task.id).targetVersion, "v2")
    assert.doesNotMatch(input, /目标版本|targetVersion|v1|v2/)
  })

  it("后台阶段回报让看板任务换列时保留派发草稿，核对新版后只发送一次", async (t) => {
    const { page, task, c, dir } = await fixture(t)
    let external = 0
    await page.route("**/api/changes", (route) => route.fulfill({ json: { external, threads: null, cryo: null } }))
    await page.goto("/board")
    await page.getByRole("button", { name: "发送到 T3 · " + task.title, exact: true }).click()
    const dialog = page.locator('[data-slot="dialog-content"][data-open]')
    const note = dialog.getByLabel(/本次需求/)
    await note.fill("保留一次补充说明")
    const refetched = page.waitForResponse("**/api/board?*")
    transition(c, task.streamId!, { action: "advance", expectedStageRevision: 1 })
    external++
    await refetched
    await page.locator('.task-card[data-stage="plan"]').waitFor()
    assert.equal(await dialog.count(), 1)
    assert.equal(await note.inputValue(), "保留一次补充说明")
    const confirm = dialog.getByRole("button", { name: /用 .+ 派发/ })
    await confirm.click()
    await dialog.getByRole("button", { name: "刷新预览" }).click()
    await dialog.getByText(/规划 · 版本 2/).waitFor()
    assert.ok(!existsSync(join(dir, "commands")))
    await confirm.click()
    await dialog.waitFor({ state: "hidden" })
    assert.match(readFileSync(join(dir, "start"), "utf8"), /保留一次补充说明/)
  })

  for (const filtered of [true, false]) {
    it(`解冻期间后台刷新保留 T3 窗口及填写内容（${filtered ? "冷冻筛选" : "全部档位"}）`, async (t) => {
      const { page, task, c, dir } = await fixture(t)
      freeze(c, [task.id], false)
      let external = 0
      await page.route("**/api/changes", (route) => route.fulfill({ json: { external, threads: null, cryo: null } }))
      if (!filtered) await page.setViewportSize({ width: 390, height: 750 })
      await page.goto("/board")
      if (!filtered) await page.getByRole("button", { name: "打开工作台导航" }).click()
      await page.getByRole("button", { name: "冷藏室", exact: true }).click()
      const fridge = page.getByRole("region", { name: "冷藏室" })
      if (filtered) await fridge.getByRole("button", { name: "冷冻 1", exact: true }).click()
      await fridge.getByRole("button", { name: "发送到 T3 · " + task.title }).click()
      const dialog = page.locator('[data-slot="dialog-content"][data-open]')
      await dialog.getByRole("button", { name: "解冻并核对" }).click()
      const note = dialog.getByLabel(/本次需求/)
      await note.fill("仅核对新增的工作表")
      const refetched = page.waitForResponse("**/api/cryo")
      external++
      await refetched
      // The modal hides the fridge from the accessibility tree until it closes.
      await page.locator('section[aria-label="冷藏室"]').getByText("干爽 1", { exact: true }).waitFor()
      assert.equal(await dialog.count(), 1)
      assert.equal(await note.inputValue(), "仅核对新增的工作表")
      assert.ok(!existsSync(join(dir, "commands")))
      await page.keyboard.press("Escape")
      await dialog.waitFor({ state: "hidden" })
      const focus = filtered ? fridge.getByRole("searchbox") :
        fridge.getByRole("button", { name: "发送到 T3 · " + task.title })
      await focus.and(page.locator(":focus")).waitFor()
      if (!filtered) {
        await page.keyboard.press("Escape")
        await fridge.waitFor({ state: "hidden" })
      }
    })
  }

  for (const filtered of [false, true]) {
    for (const cancel of [false, true]) {
      const scope = filtered ? "冷冻筛选" : "全部档位"
      it(`解冻后立即${cancel ? "取消" : "按 Esc"}，分组刷新后焦点仍在冷藏室（${scope}）`, async (t) => {
        const { page, task, c, dir } = await fixture(t)
        freeze(c, [task.id], false)
        if (cancel) await page.emulateMedia({ reducedMotion: "no-preference" })
        await page.goto("/board")
        await page.getByRole("button", { name: "冷藏室", exact: true }).click()
        const fridge = page.getByRole("region", { name: "冷藏室" })
        if (filtered) await fridge.getByRole("button", { name: "冷冻 1", exact: true }).click()
        const launch = fridge.getByRole("button", { name: "发送到 T3 · " + task.title })
        await launch.click()
        const dialog = page.getByRole("dialog", { name: /解冻后发送到 T3|确认派发到 T3/ })
        await dialog.getByRole("button", { name: "解冻并核对" }).click()
        await dialog.getByLabel(/本次需求/).waitFor()
        if (cancel) await dialog.getByRole("button", { name: "取消" }).click()
        else await page.keyboard.press("Escape")
        await dialog.waitFor({ state: "hidden" })
        await fridge.getByText("干爽 1", { exact: true }).waitFor()
        const focus = filtered ? fridge.getByRole("searchbox") : launch
        await focus.and(page.locator(":focus")).waitFor()
        assert.ok(!existsSync(join(dir, "commands")))
      })
    }
  }

  it("冷藏室过滤后手动解冻，原位配置项目，长预览内滚动，变化后重新确认", async (t) => {
    const { page, task, c, db, dir } = await fixture(t, false)
    freeze(c, [task.id], false)
    await page.goto("/board")
    await page.getByRole("button", { name: "冷藏室", exact: true }).click()
    const fridge = page.getByRole("region", { name: "冷藏室" })
    await fridge.getByRole("button", { name: "冷冻 1", exact: true }).click()
    const launch = fridge.getByRole("button", { name: "发送到 T3 · " + task.title })
    await launch.click()
    const dialog = page.locator('[data-slot="dialog-content"][data-open]')
    await dialog.getByText(/Task 已冻结/).waitFor()
    assert.equal(node(db, task.id).status, "snoozed")
    assert.equal(await dialog.getByRole("button", { name: /用 .+ 派发/ }).count(), 0)
    await dialog.getByRole("button", { name: "解冻并核对" }).click()
    await dialog.getByText(/请在项目设置/).waitFor()
    assert.equal(node(db, task.id).status, "open")
    assert.ok(!existsSync(join(dir, "commands")))
    await dialog.getByRole("button", { name: "编辑项目" }).click()
    await dialog.getByLabel("本机目录").fill(dir)
    await dialog.getByRole("button", { name: "保存并核对" }).click()
    await dialog.getByText(dir).waitFor()
    const confirm = dialog.getByRole("button", { name: /用 .+ 派发/ })
    updateNode(c, task.id, { bodyMd: "有变化\n" + "验收".repeat(4000), expectedBodyRevision: task.bodyRevision })
    await confirm.click()
    await dialog.getByRole("button", { name: "刷新预览" }).click()
    await dialog.getByRole("region", { name: "交接内容" }).getByText(/有变化/).waitFor()
    assert.ok(!existsSync(join(dir, "commands")))
    assert.ok(await dialog.evaluate((element) => {
      const body = element.querySelector('[aria-label="交接内容"]')!
      const footer = element.querySelector('[data-slot="dialog-footer"]')!
      return element.scrollWidth <= element.clientWidth && body.scrollHeight > body.clientHeight
        && footer.getBoundingClientRect().bottom <= innerHeight
    }))
    await confirm.click()
    await dialog.waitFor({ state: "hidden" })
    assert.match(readFileSync(join(dir, "start"), "utf8"), /有变化/)
    assert.equal(taskExecution(db, task.id).links[0].t3ThreadId, "work")
  })
})
