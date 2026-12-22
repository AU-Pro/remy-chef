import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it, type TestContext } from "node:test"
import { chromium, type Browser, type Locator, type Page } from "playwright"
import { MediaUpload } from "../packages/shared/src"
import { root } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import { fileSetup, png, setup } from "./support"

const report = [
  "## 评审目标",
  "将采访材料整理成三种开场。读者看完第一段，就能明白故事发生在哪里、谁在做选择。",
  "### 样例一　从一个动作开始",
  "周六清晨，阿岚把三颗青梅放进玻璃罐。窗台上已经排了十一个罐子，每一只都贴着手写日期。",
  "- [x] 核对原始录音",
  "- [ ] 补齐场景细节",
  "- [ ] 确认引语来源",
  "### 样例二　保留一个问题",
  "为什么偏偏是今年？她想了一会儿，说，‘也许等明年，树就长到窗台上了。’",
  "### 样例三　先交代变化",
  "这条小路从前只通向果园。如今每天清晨，都有一辆载着空玻璃罐的自行车从这里经过。",
].join("\n\n")
const longBody = Array.from({ length: 24 }, (_, i) => report.replace("评审目标", "第 " + (i + 1) + " 组开场样例")).join("\n\n")

async function shot(page: Page, name: string) {
  if (process.env.REMY_EDITOR_SHOTS) {
    await page.screenshot({ path: join(process.env.REMY_EDITOR_SHOTS, name + ".png"), animations: "disabled", timeout: 30000 })
  }
}

async function inView(panel: Locator) {
  const bounds = await panel.evaluate((el) => {
    const box = el.getBoundingClientRect()
    return {
      horizontal: box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth,
      vertical: box.top >= 0 && box.bottom <= innerHeight,
    }
  })
  assert.deepEqual(bounds, { horizontal: true, vertical: true })
}

async function checkTitleAlignment(dialog: Locator) {
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)))
  const delta = await dialog.locator(".editor-title").evaluate((row) => {
    const icon = row.querySelector("button")!.getBoundingClientRect()
    const title = row.querySelector("textarea")!
    const style = getComputedStyle(title)
    const firstLine = title.getBoundingClientRect().top + title.clientTop + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2
    return icon.top + icon.height / 2 - firstLine
  })
  assert.ok(Math.abs(delta) <= 1, "图标与首行相差 " + delta + "px")
}

async function beginComposition(page: Page, field: Locator) {
  await field.focus()
  await field.evaluate((el: HTMLInputElement | HTMLTextAreaElement) => el.setSelectionRange(0, 0))
  const ime = await page.context().newCDPSession(page)
  await ime.send("Input.imeSetComposition", { text: "zhongwen", selectionStart: 8, selectionEnd: 8 })
  return ime
}

describe("节点专注编辑与阶段操作", () => {
  let dist: string, browser: Browser
  before(async () => {
    dist = mkdtempSync(join(tmpdir(), "remy-focus-web-"))
    const web = join(root, "apps/web")
    const vite = createRequire(join(web, "package.json"))("vite")
    await vite.build({ root: web, logLevel: "silent", build: { outDir: dist } })
    browser = await chromium.launch()
  })
  after(async () => {
    await browser?.close()
    rmSync(dist, { recursive: true, force: true })
  })

  async function fixture(t: TestContext, mobile = false) {
    let page: Page, server: ReturnType<typeof listen>
    const errors: string[] = []
    t.after(async () => {
      await page?.close()
      if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
      assert.deepEqual(errors, [])
    })
    const api = setup(t)
    server = listen(api.db, 0, dist)
    await once(server, "listening")
    const address = server.address()
    assert.ok(address && typeof address !== "string")
    page = await browser.newPage({
      baseURL: "http://127.0.0.1:" + address.port,
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      reducedMotion: mobile ? "reduce" : "no-preference",
    })
    page.on("pageerror", (error) => errors.push(error.message))
    await page.route(/\/api\/streams\/[^/]+\/(dispatch|send|sync)/, (route) => {
      errors.push("不应触发 T3 操作")
      return route.abort()
    })
    page.setDefaultTimeout(15000)
    const project = await api.req("POST", "/projects", { name: "周末采访", kind: "code", localPath: dist }, 201)
    if (mobile) await api.req("PATCH", "/settings", { theme: "dark" })
    const task = await api.make("task", "整理三种开场样例", project.id)
    const inspector = page.locator("aside.inspector")
    const dialog = page.getByRole("dialog", { name: "专注编辑", exact: true })
    const openTask = async () => {
      await page.goto("/board")
      await page.getByRole("button", { name: task.title, exact: true }).click()
      await inspector.getByLabel("Markdown 正文").waitFor()
    }
    const editElsewhere = async (change: { title?: string; bodyMd?: string; expectedBodyRevision: number }) => {
      const updated = await api.req("PATCH", "/nodes/" + task.id, change)
      // The fixture shares one SQLite connection. Simulate the other connection's
      // data_version and wait until the inspector has rendered the new node.
      await page.route("**/api/changes", (route) => route.fulfill({
        json: { external: updated.bodyRevision, threads: null, cryo: null },
      }))
      await inspector.locator('time[datetime="' + updated.updatedAt + '"]').waitFor({ state: "attached" })
      return updated
    }
    return { ...api, project, task, page, openTask, inspector, dialog, editElsewhere }
  }

  it("看板和专注编辑在正文中间输入，自动保存不回填旧值或移动选区和滚动位置", async (t) => {
    const { page, task, inspector, dialog, req, openTask } = await fixture(t)
    let expected = "第一条采访记录。再核对一下。\n".repeat(80)
    const path = "/nodes/" + task.id
    await req("PATCH", path, { bodyMd: expected, expectedBodyRevision: task.bodyRevision })
    await openTask()
    for (const panel of [inspector, dialog]) {
      if (panel === dialog) await inspector.getByRole("button", { name: "专注编辑" }).click()
      const field = panel.getByLabel("Markdown 正文")
      await field.focus()
      await field.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(133, 133))
      const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith(path))
      await page.keyboard.insertText("稿")
      expected = expected.slice(0, 133) + "稿" + expected.slice(133)
      const position = () => field.evaluate((el: HTMLTextAreaElement) =>
        [el.selectionStart, el.selectionEnd, el.selectionDirection, el.scrollTop, el === document.activeElement])
      assert.deepEqual((await position()).slice(0, 2), [134, 134])
      if (panel === dialog) {
        await page.keyboard.down("Shift")
        await page.keyboard.press("ArrowLeft")
        await page.keyboard.up("Shift")
      }
      await field.evaluate((el) => { el.scrollTop = 110 })
      const before = await position()
      assert.equal(before[3], 110)
      assert.ok((await saved).ok())
      await panel.getByText("已保存", { exact: true }).waitFor()
      assert.equal(await field.inputValue(), expected)
      assert.deepEqual(await position(), before)
      assert.equal((await req("GET", path)).node.bodyMd, expected)
    }
  })

  it("长文只有一份编辑器，切换写作、预览、分栏、专注保留选区和滚动，同步前保存一次", async (t) => {
    const { page, inspector, dialog, openTask, task, req } = await fixture(t)
    await req("PATCH", "/nodes/" + task.id, { bodyMd: longBody, expectedBodyRevision: task.bodyRevision })
    await openTask()
    const writes: string[] = []
    page.on("request", (request) => {
      if (request.method() === "PATCH" && request.url().endsWith("/nodes/" + task.id)) {
        writes.push(request.postDataJSON().bodyMd)
      }
    })
    const body = page.getByLabel("Markdown 正文")
    await body.evaluate((el: HTMLTextAreaElement) => {
      el.focus()
      el.setSelectionRange(512, 520, "backward")
      el.scrollTop = (el.scrollHeight - el.clientHeight) * 0.4
    })
    const selection = () => body.evaluate((el: HTMLTextAreaElement) => [
      el.selectionStart, el.selectionEnd, el.selectionDirection,
      Math.round(el.scrollTop / (el.scrollHeight - el.clientHeight) * 100),
    ])
    await inspector.getByRole("button", { name: "专注编辑" }).click()
    await dialog.getByLabel("Markdown 正文").waitFor()
    await inView(dialog)
    await checkTitleAlignment(dialog)
    assert.equal(await page.locator('textarea[aria-label="Markdown 正文"]').count(), 1)
    assert.ok((await body.boundingBox())!.width > 850 && (await body.boundingBox())!.height > 600)
    assert.deepEqual(await selection(), [512, 520, "backward", 40])
    await dialog.getByRole("button", { name: "预览" }).click()
    await dialog.getByRole("region", { name: "Markdown 预览" }).evaluate((el) => { el.scrollTop = 640 })
    await dialog.getByRole("button", { name: "分栏" }).click()
    assert.deepEqual(await selection(), [512, 520, "backward", 40])
    await dialog.getByRole("button", { name: "写作" }).click()
    await page.keyboard.press("Escape")
    await inspector.getByLabel("Markdown 正文").waitFor()
    assert.deepEqual(await selection(), [512, 520, "backward", 40])
    await body.press("Control+Shift+Enter")
    await dialog.waitFor()
    await body.evaluate((el) => { el.scrollTop = 0 })
    await shot(page, "editor-writing")
    await body.fill(report)
    await dialog.getByRole("button", { name: "分栏" }).click()
    await dialog.getByRole("heading", { name: "评审目标" }).waitFor()
    const pane = dialog.getByRole("region", { name: "Markdown 预览" })
    assert.ok((await pane.boundingBox())!.x > (await body.boundingBox())!.x + 500)
    await shot(page, "editor-split")
    const revised = "核对正文与采访录音。"
    await body.fill(revised)
    await dialog.getByText("同步到 T3", { exact: true }).click()
    const handoff = page.getByRole("dialog", { name: "确认派发到 T3" })
    await handoff.getByText(revised, { exact: false }).waitFor()
    await handoff.getByRole("button", { name: "取消" }).click()
    await handoff.waitFor({ state: "hidden" })
    assert.ok(await dialog.isVisible())
    await page.keyboard.press("Escape")
    await inspector.getByLabel("Markdown 正文").waitFor()
    assert.equal(await body.inputValue(), revised)
    assert.equal(writes.filter((text) => text === revised).length, 1)
    assert.equal((await req("GET", "/nodes/" + task.id)).node.bodyMd, revised)
  })

  it("390px 暗色下标题折行、分栏上下排列，输入法不误关，冲突保留草稿并可重新载入", async (t) => {
    const { page, inspector, dialog, openTask, task, req, editElsewhere } = await fixture(t, true)
    await openTask()
    await inspector.getByRole("button", { name: "专注编辑" }).click()
    const body = dialog.getByLabel("Markdown 正文")
    const title = dialog.getByLabel("标题", { exact: true })
    await title.fill("周末采访记录整理与场景复核，核对开场样例中的时间、人物与地点")
    const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/nodes/" + task.id))
    await body.fill(report)
    await saved
    await dialog.getByText("已保存").waitFor()
    await dialog.getByRole("button", { name: "分栏" }).click()
    const preview = dialog.getByRole("region", { name: "Markdown 预览" })
    await inView(dialog)
    assert.ok((await title.boundingBox())!.height > 55)
    await checkTitleAlignment(dialog)
    assert.ok((await body.boundingBox())!.width > 300)
    assert.ok((await preview.boundingBox())!.y > (await body.boundingBox())!.y + 150)
    await body.evaluate((el) => { el.scrollTop = 0 })
    await preview.evaluate((el) => { el.scrollTop = 0 })
    await shot(page, "editor-mobile-dark")
    const ime = await beginComposition(page, body)
    await body.dispatchEvent("keydown", { key: "Escape", isComposing: true })
    assert.ok(await dialog.isVisible())
    assert.ok(await dialog.getByText("同步到 T3", { exact: true }).isDisabled())
    const { node } = await req("GET", "/nodes/" + task.id)
    assert.equal(node.bodyMd, report)
    const updated = await editElsewhere({
      title: "另一位编辑的标题", bodyMd: "另一位编辑的正文", expectedBodyRevision: node.bodyRevision,
    })
    assert.equal(await body.inputValue(), "zhongwen" + report)
    assert.equal(await title.inputValue(), node.title)
    const rejected = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/nodes/" + task.id))
    await ime.send("Input.insertText", { text: "中文" })
    await body.press("Control+s")
    const response = await rejected
    assert.equal(response.status(), 409)
    assert.equal(response.request().postDataJSON().expectedBodyRevision, node.bodyRevision)
    await dialog.getByText("另一处已更新正文").waitFor()
    assert.equal(await body.inputValue(), "中文" + report)
    assert.equal(await title.inputValue(), node.title)
    assert.ok(await dialog.getByText("同步到 T3", { exact: true }).isDisabled())
    assert.deepEqual((await req("GET", "/nodes/" + task.id)).node, updated)
    await dialog.getByRole("button", { name: "载入最新版" }).click()
    await dialog.getByText("已保存").waitFor()
    assert.equal(await body.inputValue(), updated.bodyMd)
    assert.equal(await title.inputValue(), updated.title)
    await page.keyboard.press("Escape")
    await inspector.getByLabel("Markdown 正文").waitFor()
    await inView(inspector)
  })

  it("原位标题取消组词后显示外部新稿，不产生本地修改", async (t) => {
    const { page, inspector, openTask, task, editElsewhere, req } = await fixture(t)
    await openTask()
    const title = inspector.getByLabel("标题", { exact: true })
    const ime = await beginComposition(page, title)
    const updated = await editElsewhere({ title: "外部修改", expectedBodyRevision: task.bodyRevision })
    assert.equal(await title.inputValue(), "zhongwen" + task.title)
    await ime.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 })
    await title.press("Control+s")
    await inspector.getByText("已保存", { exact: true }).waitFor()
    assert.equal(await title.inputValue(), updated.title)
    assert.equal((await req("GET", "/nodes/" + task.id)).node.bodyRevision, updated.bodyRevision)
  })

  it("原位标题选词后保存失败，派发前重试仍检查原版本并保留双方修改", async (t) => {
    const { page, inspector, openTask, task, editElsewhere, req } = await fixture(t)
    await openTask()
    const title = inspector.getByLabel("标题", { exact: true })
    const ime = await beginComposition(page, title)
    const updated = await editElsewhere({ title: "外部修改", expectedBodyRevision: task.bodyRevision })
    const path = "/nodes/" + task.id
    await page.route("**/api" + path, (route) => route.fulfill({
      status: 503, json: { error: { code: "busy", message: "稍后重试" } },
    }), { times: 1 })
    await ime.send("Input.insertText", { text: "中文" })
    await title.press("Control+s")
    await inspector.getByRole("button", { name: "重试" }).waitFor()
    await inspector.getByText("同步到 T3", { exact: true }).click()
    const handoff = page.getByRole("dialog", { name: "核对 T3 任务" })
    await handoff.getByText("请先保存 Task 标题和正文，再派发。").waitFor()
    await handoff.getByRole("button", { name: "取消" }).click()
    await inspector.getByText("另一处已更新正文").waitFor()
    assert.equal(await title.inputValue(), "中文" + task.title)
    assert.deepEqual((await req("GET", path)).node, updated)
  })

  it("原位标题组词期间自己的保存完成，确认选词后沿用保存成功的版本", async (t) => {
    const { page, inspector, openTask, task, req } = await fixture(t)
    await openTask()
    const release = Promise.withResolvers<void>()
    const path = "/nodes/" + task.id
    await page.route("**/api" + path, async (route) => {
      await release.promise
      await route.continue()
    }, { times: 1 })
    const body = inspector.getByLabel("Markdown 正文")
    const title = inspector.getByLabel("标题", { exact: true })
    await body.fill("先保存正文")
    await body.press("Control+s")
    await inspector.getByText("正在保存…").waitFor()
    const ime = await beginComposition(page, title)
    release.resolve()
    await inspector.getByText("待保存", { exact: true }).waitFor()
    await ime.send("Input.insertText", { text: "中文" })
    await title.press("Control+s")
    await inspector.getByText("已保存", { exact: true }).waitFor()
    const { node } = await req("GET", path)
    assert.equal(node.title, "中文" + task.title)
    assert.equal(node.bodyMd, "先保存正文")
    assert.equal(node.bodyRevision, task.bodyRevision + 2)
  })

  it("专注标题粘贴多行和 Shift+Enter 都保持单行，专注快捷键双向切换", async (t) => {
    const { page, inspector, dialog, openTask, task, req } = await fixture(t)
    await openTask()
    const inline = inspector.getByLabel("标题", { exact: true })
    await inline.selectText()
    await page.keyboard.insertText("周末采访\n复核场景")
    assert.equal(await inline.inputValue(), "周末采访 复核场景")
    await inline.press("Control+Shift+Enter")
    const title = dialog.getByLabel("标题", { exact: true })
    await title.selectText()
    await page.keyboard.insertText("采访提纲\n整理录音")
    await title.press("Shift+Enter")
    assert.equal(await title.inputValue(), "采访提纲 整理录音")
    await title.press("Meta+Shift+Enter")
    await inline.waitFor()
    await inspector.getByText("已保存", { exact: true }).waitFor()
    assert.equal(await inline.inputValue(), "采访提纲 整理录音")
    assert.equal((await req("GET", "/nodes/" + task.id)).node.title, "采访提纲 整理录音")
  })

  it("画布议题跨宽窄切换时继续专注，返回后可在需求中原位重试保存", async (t) => {
    const { page, project, req, dialog, inspector } = await fixture(t)
    const create = (nodeKind: string, title: string, y: number) =>
      req("POST", "/nodes", { projectId: project.id, nodeKind, title, x: 330, y }, 201)
    const idea = await create("idea", "讨论采访角度", 200)
    const requirement = await create("requirement", "确定采访对象", 500)
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: 1 }))
    }, project.id)
    await page.goto("/canvas")
    await page.getByTestId("rf__node-" + idea.id).dblclick()
    const popup = page.locator(".canvas-inspector")
    await popup.getByLabel("Markdown 正文").fill(report)
    await popup.getByRole("button", { name: "专注编辑" }).click()
    await dialog.getByRole("button", { name: "分栏" }).click()
    const field = dialog.getByLabel("Markdown 正文")
    await field.evaluate((el: HTMLTextAreaElement) => {
      el.focus()
      el.setSelectionRange(42, 52)
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await inspector.waitFor()
    assert.equal(await field.inputValue(), report)
    await inView(dialog)
    assert.deepEqual(await field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]), [42, 52])
    await page.setViewportSize({ width: 1440, height: 900 })
    await popup.waitFor()
    await inspector.waitFor({ state: "detached" })
    await dialog.getByRole("region", { name: "Markdown 预览" }).waitFor()
    assert.deepEqual(await field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]), [42, 52])
    await dialog.getByRole("button", { name: "退出专注编辑" }).click()
    assert.equal(await popup.getByLabel("Markdown 正文").inputValue(), report)
    await page.keyboard.press("Escape")
    await popup.waitFor({ state: "hidden" })
    await page.getByTestId("rf__node-" + requirement.id).dblclick()
    const body = popup.getByLabel("Markdown 正文")
    const path = "/nodes/" + requirement.id
    await body.waitFor()
    await page.route("**/api" + path, (route) => route.fulfill({
      status: 503, json: { error: { code: "busy", message: "稍后重试" } },
    }), { times: 1 })
    await body.fill("先取得授权")
    await body.press("Meta+s")
    await popup.getByRole("button", { name: "重试" }).click()
    await popup.getByText("已保存").waitFor()
    assert.equal((await req("GET", path)).node.bodyMd, "先取得授权")
    await popup.getByRole("button", { name: "专注编辑" }).click()
    assert.equal(await field.inputValue(), "先取得授权")
    await page.keyboard.press("Escape")
    await body.waitFor()
  })

  for (const action of ["complete", "accept"] as const) {
    it("待验收时" + (action === "complete" ? "直接完成显示跳过验收" : "验收通过显示完成勾选"), async (t) => {
      const { page, task, inspector, req, openTask } = await fixture(t)
      const path = "/streams/" + task.streamId + "/stage"
      for (let revision = 1; revision <= 6; revision++)
        await req("POST", path, { expectedStageRevision: revision, action: "advance" })
      await req("POST", path, { expectedStageRevision: 7, action })
      await openTask()
      await inspector.getByRole("button", { name: "执行日志" }).click()
      const acceptance = page.locator('[data-slot="stepper-item"]').filter({ hasText: "人工验收" })
      assert.equal(await acceptance.getAttribute("data-state"), action === "complete" ? "skipped" : "completed")
      assert.equal(await acceptance.locator("svg").count(), action === "complete" ? 0 : 1)
    })
  }

  it("人工跨列显示跳过的阶段，退回后按新一轮进度显示", async (t) => {
    const { page, task, inspector, req, openTask } = await fixture(t)
    let node = task
    for (const toColumnId of ["global_plan", "global_build", "global_accept"]) {
      node = await req("POST", "/board/moves", {
        view: { track: "global", filter: "all" },
        taskId: node.id,
        fromColumnId: node.globalBoardColumnId,
        toColumnId,
        expectedStageRevision: node.stageRevision,
      })
    }
    await openTask()
    await inspector.getByRole("button", { name: "执行日志" }).click()
    const steps = page.getByRole("group", { name: "全部执行阶段" })
    const skipped = steps.locator('[data-state="skipped"]')
    await steps.waitFor()
    assert.deepEqual(await skipped.locator('[data-slot="stepper-title"]').allTextContents(), ["方案评审", "代码评审", "测试"])
    assert.equal(await skipped.locator("svg").count(), 0)
    assert.equal(await steps.getByText("跳过", { exact: true }).count(), 3)
    assert.equal(await steps.locator('[aria-current="step"] [data-slot="stepper-title"]').innerText(), "人工验收")

    await page.getByRole("button", { name: "退回 Plan" }).click()
    const form = page.getByRole("dialog", { name: "退回 Plan" })
    await form.getByLabel("退回原因").fill("先评审方案")
    await form.getByRole("button", { name: "退回", exact: true }).click()
    await page.getByRole("button", { name: "推进至方案评审" }).waitFor()
    assert.equal(await skipped.count(), 0)
  })

  it("阶段按主线推进，退回规划后折叠历史可查，Esc 先回到工具再回详情", async (t) => {
    const { page, task, inspector, req, openTask } = await fixture(t)
    for (let revision = 1; revision <= 6; revision++) {
      await req("POST", "/streams/" + task.streamId + "/stage", { expectedStageRevision: revision, action: "advance" })
    }
    await openTask()
    const trigger = inspector.getByRole("button", { name: "执行日志" })
    await trigger.press("Enter")
    const panel = page.getByRole("dialog", { name: "执行日志" })
    await panel.getByRole("button", { name: "退回 Plan" }).click()
    const form = page.getByRole("dialog", { name: "退回 Plan" })
    await form.getByLabel("退回原因").fill("补充采访对象的授权范围")
    await form.getByRole("button", { name: "退回", exact: true }).click()
    await form.waitFor({ state: "hidden" })
    await panel.getByText("第 2 轮", { exact: true }).waitFor()
    for (const label of ["方案评审", "开发"]) await panel.getByRole("button", { name: "推进至" + label }).click()
    await panel.getByRole("button", { name: "推进至代码评审" }).waitFor()
    assert.equal(await panel.locator('[data-slot="stepper-item"]').count(), 8)
    assert.equal(await panel.locator('[aria-current="step"] [data-slot="stepper-title"]').innerText(), "开发")
    assert.equal(await panel.getByRole("list", { name: "轮次历史" }).count(), 0)
    assert.ok((await panel.getByRole("tabpanel").boundingBox())!.height <= 680)
    await inView(panel)
    await shot(page, "editor-stages")
    await panel.getByRole("button", { name: /轮次历史/ }).click()
    await panel.getByText("补充采访对象的授权范围").waitFor()
    await inView(panel)
    await shot(page, "editor-rounds")
    await page.keyboard.press("Escape")
    await panel.waitFor({ state: "hidden" })
    assert.ok(await trigger.evaluate((el) => document.activeElement === el))
    assert.ok(await inspector.isVisible())
  })

  async function imageFixture(t: TestContext, mobile = false) {
    let page: Page, server: ReturnType<typeof listen>
    const errors: string[] = []
    const api = fileSetup(t)
    t.after(async () => {
      await page?.close()
      if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
      assert.deepEqual(errors, [])
    })
    server = listen(api.db, 0, dist)
    await once(server, "listening")
    const address = server.address()
    assert.ok(address && typeof address !== "string")
    page = await browser.newPage({
      baseURL: "http://127.0.0.1:" + address.port,
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      reducedMotion: mobile ? "reduce" : "no-preference",
      colorScheme: mobile ? "dark" : "light",
    })
    page.on("pageerror", (error) => errors.push(error.message))
    page.setDefaultTimeout(15000)
    const project = await api.req("POST", "/projects", { name: "周末采访", kind: "code", localPath: api.dir }, 201)
    if (mobile) await api.req("PATCH", "/settings", { theme: "dark" })
    const task = await api.make("task", "整理三种开场样例", project.id)
    const inspector = page.locator("aside.inspector")
    const dialog = page.getByRole("dialog", { name: "专注编辑", exact: true })
    const openTask = async (title = task.title) => {
      await page.goto("/board")
      await page.getByRole("button", { name: title, exact: true }).click()
      await inspector.getByLabel("Markdown 正文").waitFor()
    }
    const chooseFiles = async (panel: Locator, files: { name: string; mimeType: string; buffer: Buffer }[]) => {
      const chooser = page.waitForEvent("filechooser")
      await panel.getByRole("button", { name: "上传图片", exact: true }).click()
      await (await chooser).setFiles(files)
    }
    return { ...api, project, task, page, openTask, inspector, dialog, chooseFiles }
  }

  async function pasteImages(page: Page, locator: Locator, files: { name: string; type: string }[]) {
    return locator.evaluate((el, payload) => {
      const transfer = new DataTransfer()
      for (const file of payload) {
        const binary = atob(file.base64)
        const bytes = new Uint8Array(binary.length)
        for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
        transfer.items.add(new File([bytes], file.name, { type: file.type }))
      }
      const event = new Event("paste", { bubbles: true, cancelable: true })
      Object.defineProperty(event, "clipboardData", { value: transfer })
      return !el.dispatchEvent(event)
    }, files.map((file) => ({ ...file, base64: png.toString("base64") })))
  }

  async function dropImages(page: Page, locator: Locator, name: string) {
    await locator.evaluate((el, payload) => {
      const transfer = new DataTransfer()
      const binary = atob(payload.base64)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
      transfer.items.add(new File([bytes], payload.name, { type: "image/png" }))
      for (const type of ["dragenter", "dragover", "drop"]) {
        const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer })
        el.dispatchEvent(event)
      }
    }, { name, base64: png.toString("base64") })
  }

  it("窄栏和专注编辑都能选择、拖入和粘贴图片，并保留当前写作模式", async (t) => {
    const { page, inspector, dialog, openTask, task, req, chooseFiles } = await imageFixture(t)
    await openTask()
    const path = "/nodes/" + task.id
    await chooseFiles(inspector, [{ name: "现场.png", mimeType: "image/png", buffer: png }])
    await inspector.getByRole("button", { name: "已插入图片 · 查看预览" }).click()
    await inspector.getByRole("region", { name: "Markdown 预览" }).locator("img").waitFor()
    await inspector.getByText("已保存").waitFor()
    assert.match((await req("GET", path)).node.bodyMd, /!\[[^\]]*现场\]\(\/api\/media\//)
    await inspector.getByRole("button", { name: "分栏" }).click()
    await pasteImages(page, inspector.getByLabel("Markdown 正文"), [{ name: "粘贴.png", type: "image/png" }])
    await dropImages(page, inspector.locator(".editor-panes"), "拖入.png")
    await inspector.getByText("已保存").waitFor()
    const inline = (await req("GET", path)).node.bodyMd
    assert.match(inline, /粘贴/)
    assert.match(inline, /拖入/)
    await inspector.getByRole("button", { name: "专注编辑" }).click()
    await chooseFiles(dialog, [
      { name: "第一张.png", mimeType: "image/png", buffer: png },
      { name: "第二张.png", mimeType: "image/png", buffer: png },
    ])
    await dialog.getByRole("button", { name: "预览" }).click()
    await dropImages(page, dialog.locator(".editor-panes"), "预览拖入.png")
    await dialog.getByRole("button", { name: "分栏" }).click()
    await pasteImages(page, dialog.getByLabel("Markdown 正文"), [{ name: "分栏粘贴.png", type: "image/png" }])
    await dialog.getByText("已保存").waitFor()
    const focused = (await req("GET", path)).node.bodyMd
    assert.match(focused, /第一张/)
    assert.match(focused, /第二张/)
    assert.match(focused, /预览拖入/)
    assert.match(focused, /分栏粘贴/)
    const shots = focused.match(/!\[[^\]]*\]\(\/api\/media\//g) ?? []
    assert.equal(new Set(shots).size, shots.length)
  })

  async function holdMedia(page: Page) {
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    await page.route("**/api/media", async (route) => {
      await gate
      await route.continue()
    })
    return release
  }

  it("正文和图片自动保存遇到网络失败，显示保存失败并能原位重试", async (t) => {
    const { page, inspector, task, openTask, chooseFiles, req } = await imageFixture(t)
    await openTask()
    const path = "/nodes/" + task.id
    const body = inspector.getByLabel("Markdown 正文")
    const status = inspector.locator(".editor-meta [role=status]")
    let fail = false
    await page.route("**/api" + path, (route) => {
      if (fail && route.request().method() === "PATCH") {
        fail = false
        return route.abort("failed")
      }
      return route.continue()
    })
    for (const image of [false, true]) {
      fail = true
      if (image) await chooseFiles(inspector, [{ name: "现场.png", mimeType: "image/png", buffer: png }])
      else await body.fill("采访现场")
      await status.filter({ hasText: "保存失败" }).waitFor()
      const expected = await body.inputValue()
      assert.match(expected, image ? /!\[现场\]\(\/api\/media\// : /采访现场/)
      assert.notEqual((await req("GET", path)).node.bodyMd, expected)
      await status.getByRole("button", { name: "重试" }).click()
      await status.filter({ hasText: "已保存" }).waitFor()
      assert.equal(await status.getByRole("button").count(), 0)
      assert.equal((await req("GET", path)).node.bodyMd, expected)
    }
  })

  it("从看板派发等待上传，失败后阻止派发，重试成功才预览并确认新图片", async (t) => {
    const { page, inspector, task, openTask, chooseFiles, req } = await imageFixture(t)
    await openTask()
    const gate = Promise.withResolvers<void>()
    await page.route("**/api/media", async (route) => {
      await gate.promise
      await route.fulfill({ status: 503, json: { error: { message: "图片服务暂时不可用" } } })
    }, { times: 1 })
    const dispatches: string[] = []
    await page.route("**/api/streams/*/dispatch", (route) => {
      dispatches.push(route.request().postDataJSON().expectedVersion)
      return route.fulfill({ json: { links: [{ streamId: task.streamId, t3ThreadId: "test-thread" }] } })
    })
    const previewPath = "/api/tasks/" + task.id + "/t3/preview"
    const previews: string[] = []
    page.on("request", (request) => {
      if (request.url().endsWith(previewPath)) previews.push(request.url())
    })
    await chooseFiles(inspector, [{ name: "派发.png", mimeType: "image/png", buffer: png }])
    await inspector.getByText("正在上传图片…", { exact: true }).waitFor()
    assert.ok(await inspector.getByText("同步到 T3", { exact: true }).isDisabled())
    await inspector.getByRole("button", { name: "关闭详情" }).click()
    await inspector.waitFor({ state: "hidden" })
    await page.getByRole("button", { name: "发送到 T3 · " + task.title, exact: true }).click()
    const checking = page.getByRole("dialog", { name: "核对 T3 任务" })
    await checking.getByRole("status", { name: "正在等待图片上传" }).waitFor()
    gate.resolve()
    await checking.getByText("有图片上传失败，请重试或关闭后再派发。").waitFor()
    assert.equal(await checking.getByRole("button", { name: "用 Codex 派发" }).count(), 0)
    assert.deepEqual(previews, [])
    assert.deepEqual(dispatches, [])
    await checking.getByRole("button", { name: "取消" }).click()
    await checking.waitFor({ state: "hidden" })
    await page.getByRole("button", { name: task.title, exact: true }).click()
    const uploaded = page.waitForResponse((r) => r.url().endsWith("/api/media") && r.ok())
    await inspector.getByRole("button", { name: "重试 派发.png" }).click()
    const { url } = MediaUpload.parse(await (await uploaded).json())
    const reviewed = page.waitForResponse((r) => r.url().endsWith(previewPath))
    await inspector.getByText("同步到 T3", { exact: true }).click()
    const handoff = page.getByRole("dialog", { name: "确认派发到 T3" })
    const preview = await (await reviewed).json()
    assert.deepEqual(preview.media, [{ url, source: "task", available: true }])
    assert.equal(await handoff.getByRole("img", { name: "派发" }).getAttribute("src"), url)
    assert.ok((await req("GET", "/nodes/" + task.id)).node.bodyMd.includes(url))
    assert.deepEqual(dispatches, [])
    await handoff.getByRole("button", { name: "用 Codex 派发" }).click()
    await handoff.waitFor({ state: "hidden" })
    assert.deepEqual(dispatches, [preview.version])
  })

  it("上传过程中继续输入和开关专注，图片仍插在最新光标后", async (t) => {
    const { page, inspector, dialog, openTask, chooseFiles } = await imageFixture(t)
    const release = await holdMedia(page)
    await openTask()
    const field = inspector.getByLabel("Markdown 正文")
    await field.fill("开头")
    await field.press("Control+s")
    await inspector.getByText("已保存", { exact: true }).waitFor()
    await chooseFiles(inspector, [{ name: "进行中.png", mimeType: "image/png", buffer: png }])
    await inspector.getByText("正在上传图片").first().waitFor()
    await field.press("End")
    await page.keyboard.type("补充")
    await inspector.getByRole("button", { name: "专注编辑" }).click()
    await dialog.getByLabel("Markdown 正文").waitFor()
    release()
    await dialog.getByText("已保存").waitFor()
    const value = await dialog.getByLabel("Markdown 正文").inputValue()
    assert.match(value, /^开头补充!\[进行中\]/)
  })

  it("切换卡片、关闭详情和画布宽窄切换时，进行中的上传仍会写入原卡片", async (t) => {
    const { page, inspector, openTask, task, req, project, chooseFiles } = await imageFixture(t)
    const other = await req("POST", "/nodes", { nodeKind: "task", title: "另一张采访卡", projectId: project.id }, 201)
    const release = await holdMedia(page)
    await openTask()
    await chooseFiles(inspector, [{ name: "切换.png", mimeType: "image/png", buffer: png }])
    await inspector.getByText("正在上传图片").first().waitFor()
    await page.getByRole("button", { name: other.title, exact: true }).click()
    await inspector.getByLabel("标题", { exact: true }).waitFor()
    assert.equal(await inspector.getByLabel("标题", { exact: true }).inputValue(), other.title)
    const saved = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes(task.id) && response.ok())
    release()
    assert.ok(await saved)
    assert.match((await req("GET", "/nodes/" + task.id)).node.bodyMd, /切换/)
    await page.unroute("**/api/media")
    const releaseClose = await holdMedia(page)
    await page.getByRole("button", { name: task.title, exact: true }).click()
    await inspector.getByLabel("Markdown 正文").waitFor()
    await chooseFiles(inspector, [{ name: "关闭后.png", mimeType: "image/png", buffer: png }])
    await inspector.getByText("正在上传图片").first().waitFor()
    await page.getByRole("button", { name: "关闭详情" }).click()
    await inspector.waitFor({ state: "hidden" })
    const closed = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes(task.id) && response.ok())
    releaseClose()
    assert.ok(await closed)
    await req("PATCH", "/canvas/layout", {
      space: project.id,
      frames: [],
      nodes: [
        { id: task.id, x: 40, y: 180, frameId: null, expectedLayoutRevision: task.layoutRevision },
        { id: other.id, x: 520, y: 40, frameId: null, expectedLayoutRevision: other.layoutRevision },
      ],
    })
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: 1 }))
    }, project.id)
    await page.unroute("**/api/media")
    const releaseResize = await holdMedia(page)
    await page.goto("/canvas")
    await page.getByTestId("rf__node-" + task.id).dblclick()
    const popup = page.locator(".canvas-inspector")
    await popup.getByLabel("Markdown 正文").waitFor()
    await chooseFiles(popup, [{ name: "缩放.png", mimeType: "image/png", buffer: png }])
    await popup.getByText("正在上传图片").first().waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    await inspector.waitFor()
    await page.setViewportSize({ width: 1440, height: 900 })
    await popup.waitFor()
    const resized = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes(task.id) && response.ok())
    releaseResize()
    assert.ok(await resized)
    assert.match((await req("GET", "/nodes/" + task.id)).node.bodyMd, /缩放/)
  })

  it("组词期间文字粘贴保持原样，图片立即上传并等待选词，失败可重试，冲突保留本地图片", async (t) => {
    const { page, inspector, openTask, task, req, chooseFiles } = await imageFixture(t)
    await openTask()
    const field = inspector.getByLabel("Markdown 正文")
    const path = "/nodes/" + task.id
    const media: string[] = []
    page.on("request", (request) => {
      if (request.url().includes("/api/media")) media.push(request.url())
    })
    await field.focus()
    const pasteText = () => field.evaluate((el, text) => {
      const transfer = new DataTransfer()
      transfer.setData("text/plain", text)
      const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer })
      return !el.dispatchEvent(event)
    }, "普通文字")
    assert.equal(await pasteText(), false)
    assert.deepEqual(media, [])
    await page.keyboard.insertText("普通文字")
    assert.equal(await field.inputValue(), "普通文字")
    const ime = await beginComposition(page, field)
    assert.equal(await pasteText(), false)
    assert.equal(await pasteImages(page, field, [{ name: "组词.png", type: "image/png" }]), true)
    await inspector.getByText("等待输入结束后插入图片…").waitFor()
    assert.equal(await field.inputValue(), "zhongwen普通文字")
    assert.equal(media.length, 1)
    await ime.send("Input.insertText", { text: "中文" })
    await field.press("Control+s")
    await inspector.getByText("已保存", { exact: true }).waitFor()
    const composed = (await req("GET", path)).node.bodyMd
    assert.match(composed, /中文/)
    assert.match(composed, /普通文字/)
    assert.equal(composed.match(/!\[组词\]\(\/api\/media\//g)?.length, 1)
    let fail = true
    await page.route("**/api/media", (route) => {
      if (!fail) return route.continue()
      fail = false
      return route.fulfill({
        status: 415,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "unsupported_media_type", message: "请上传有效的 PNG、JPEG、GIF 或 WebP 图片" } }),
      })
    })
    await chooseFiles(inspector, [{ name: "失败.png", mimeType: "image/png", buffer: png }])
    await inspector.getByRole("button", { name: "重试 失败.png" }).click()
    await inspector.getByText("已保存").waitFor()
    assert.equal(((await req("GET", path)).node.bodyMd.match(/失败/g) ?? []).length, 1)
    const current = (await req("GET", path)).node
    let hold = () => {}
    const gate = new Promise<void>((resolve) => { hold = resolve })
    await page.route("**/api/nodes/" + task.id, async (route) => {
      if (route.request().method() === "PATCH") await gate
      await route.continue()
    })
    await chooseFiles(inspector, [{ name: "冲突.png", mimeType: "image/png", buffer: png }])
    await page.waitForFunction(() => {
      const input = document.querySelector("textarea")
      return input instanceof HTMLTextAreaElement && input.value.includes("冲突")
    })
    await req("PATCH", path, { bodyMd: "外部正文", expectedBodyRevision: current.bodyRevision })
    hold()
    await inspector.getByText("另一处已更新正文").waitFor()
    assert.match(await field.inputValue(), /冲突/)
    assert.equal((await req("GET", path)).node.bodyMd, "外部正文")
  })

  async function storePng(upload: (body: BodyInit, headers?: Record<string, string>) => Promise<Response>) {
    const response = await upload(png, { "content-type": "image/png" })
    assert.equal(response.status, 201)
    return MediaUpload.parse(await response.json()).url
  }

  it("分栏预览中修正失效的图片地址后自动载入新图", async (t) => {
    const { openTask, inspector, upload } = await imageFixture(t)
    const good = await storePng(upload)
    await openTask()
    await inspector.getByRole("button", { name: "分栏" }).click()
    const body = inspector.getByLabel("Markdown 正文")
    const preview = inspector.getByRole("region", { name: "Markdown 预览" })
    await body.fill("![现场](/api/media/33333333-3333-4333-8333-333333333333)")
    await preview.getByRole("button", { name: "重试" }).waitFor()
    await body.fill("![现场](" + good + ")")
    const img = preview.getByRole("img", { name: "现场" })
    await img.waitFor()
    assert.equal(await img.getAttribute("src"), good)
    await img.evaluate((el: HTMLImageElement) => el.decode())
    assert.equal(await preview.getByRole("button", { name: "重试" }).count(), 0)
  })

  it("需求与议题正文首行的引用定义能在交接正文中显示图片", async (t) => {
    const { page, project, openTask, req, upload } = await imageFixture(t)
    for (const nodeKind of ["requirement", "idea"]) {
      const url = await storePng(upload)
      const source = await req("POST", "/nodes", {
        nodeKind, title: "上游", projectId: project.id, bodyMd: "[ref]: " + url + "\n\n![上游图][ref]",
      }, 201)
      const title = "检查引用 " + nodeKind
      if (nodeKind === "requirement") await req("POST", "/requirements/" + source.id + "/tasks", { title }, 201)
      else await req("POST", "/evolution/quick-task", { sourceId: source.id, title }, 201)
      await openTask(title)
      await page.getByText("同步到 T3", { exact: true }).click()
      const handoff = page.getByRole("dialog", { name: "确认派发到 T3" })
      const img = handoff.locator('[aria-label="交接内容"]').getByRole("img", { name: "上游图" })
      assert.equal(await img.getAttribute("src"), url)
      assert.equal(await handoff.locator(".markdown img").count(), 1)
    }
  })

  it("交接预览只渲染本地媒体，并标出被截断和缺失的图片", async (t) => {
    const { page, openTask, task, req, project, upload } = await imageFixture(t)
    const taskMedia = await storePng(upload)
    const originMedia = await storePng(upload)
    const missing = "/api/media/33333333-3333-4333-8333-333333333333"
    const idea = await req("POST", "/nodes", { nodeKind: "idea", title: "采访角度", projectId: project.id }, 201)
    await req("PATCH", "/nodes/" + idea.id, {
      bodyMd: "甲".repeat(500) + "\n\n![来源图](" + originMedia + ")",
      expectedBodyRevision: idea.bodyRevision,
    })
    const derived = await req("POST", "/evolution/quick-task", { sourceId: idea.id, title: "核对现场图片" }, 201)
    await req("PATCH", "/nodes/" + derived.id, {
      bodyMd: [
        "核对现场 ![任务图](" + taskMedia + ")",
        "![外链](https://evil.example/a.png)",
        "![相对](//evil.example/b.png)",
        "![接口](/api/nodes/secret)",
        "![坏编号](/api/media/not-a-uuid)",
        "![缺失图](" + missing + ")",
      ].join("\n\n"),
      expectedBodyRevision: derived.bodyRevision,
    })
    const leaks: string[] = []
    page.on("request", (request) => {
      const url = request.url()
      const host = new URL(url).hostname
      if (host !== "127.0.0.1" && host !== "localhost") leaks.push(url)
      if (/evil\.example|\/api\/nodes\/secret|not-a-uuid/.test(url)) leaks.push(url)
    })
    await openTask(derived.title)
    await page.getByText("同步到 T3", { exact: true }).click()
    const handoff = page.getByRole("dialog", { name: "确认派发到 T3" })
    await handoff.getByText("缺失图片 · 任务").waitFor()
    await handoff.getByText("上游来源").waitFor()
    assert.equal(await handoff.getByRole("button", { name: /核对卡片详情/ }).count(), 0)
    await handoff.getByText("外链").waitFor()
    await handoff.getByText("相对").waitFor()
    const srcs = await handoff.locator(".markdown img").evaluateAll((els) => els.map((el) => el.getAttribute("src")))
    assert.deepEqual(srcs.filter((src) => src === taskMedia), [taskMedia])
    assert.deepEqual(srcs.filter((src) => src === originMedia), [originMedia])
    assert.ok(srcs.every((src) => /^\/api\/media\/[0-9a-f-]{36}(\?retry=\d+)?$/.test(src ?? "")))
    assert.deepEqual(leaks, [])
  })

  it("桌面浅色和手机深色下图片编辑器不横向溢出", async (t) => {
    const { page, inspector, dialog, openTask, chooseFiles, req } = await imageFixture(t)
    await openTask()
    await chooseFiles(inspector, [{ name: "版式.png", mimeType: "image/png", buffer: png }])
    await inspector.getByRole("button", { name: "已插入图片 · 查看预览" }).click()
    const desktop = inspector.getByRole("region", { name: "Markdown 预览" }).locator("img")
    await desktop.waitFor()
    await inspector.getByRole("button", { name: "上传图片" }).focus()
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "上传图片")
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const desktopFit = await desktop.evaluate((el) => {
      const style = getComputedStyle(el)
      const box = el.getBoundingClientRect()
      return {
        objectFit: style.objectFit,
        maxHeight: parseFloat(style.maxHeight),
        width: box.width,
        limit: innerHeight * 0.6,
        pane: el.parentElement?.getBoundingClientRect().width ?? innerWidth,
      }
    })
    assert.equal(desktopFit.objectFit, "contain")
    assert.ok(desktopFit.maxHeight <= desktopFit.limit + 1)
    assert.ok(desktopFit.width <= desktopFit.pane + 1)
    await inspector.getByRole("button", { name: "专注编辑" }).click()
    await dialog.getByRole("button", { name: "分栏" }).click()
    await inView(dialog)
    await dialog.getByText("已保存").waitFor()
    await req("PATCH", "/settings", { theme: "dark" })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await page.getByRole("button", { name: "整理三种开场样例", exact: true }).click()
    await inspector.getByLabel("Markdown 正文").waitFor()
    await inspector.getByRole("button", { name: "预览" }).click()
    const mobile = inspector.getByRole("region", { name: "Markdown 预览" }).locator("img")
    await mobile.waitFor()
    assert.equal(await page.locator("html").evaluate((el) => el.classList.contains("dark")), true)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const mobileFit = await mobile.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return { width: box.width, pane: el.parentElement?.getBoundingClientRect().width ?? innerWidth }
    })
    assert.ok(mobileFit.width <= mobileFit.pane + 1)
    await inspector.getByRole("button", { name: "上传图片" }).focus()
    assert.ok(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "上传图片"))
  })

  it("手机阶段面板完整显示，必需批次未交付时阻止人工验收", async (t) => {
    const { page, task, inspector, req, openTask } = await fixture(t, true)
    for (let revision = 1; revision <= 5; revision++) {
      await req("POST", "/streams/" + task.streamId + "/stage", { expectedStageRevision: revision, action: "advance" })
    }
    await req("POST", "/tasks/" + task.id + "/batches", { title: "整理采访照片", required: true }, 201)
    await openTask()
    await inspector.getByRole("button", { name: "执行日志" }).click()
    const panel = page.getByRole("dialog", { name: "执行日志" })
    await panel.getByText(/必需批次待交付/).waitFor()
    assert.ok(await panel.getByRole("button", { name: "推进至人工验收" }).isDisabled())
    await inView(panel)
    await shot(page, "editor-blocked-dark")
  })
})
