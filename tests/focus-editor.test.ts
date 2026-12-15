import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it, type TestContext } from "node:test"
import { chromium, type Browser, type Locator, type Page } from "playwright"
import { root } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import { setup } from "./support"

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
    await inspector.getByRole("button", { name: "执行阶段" }).click()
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
    const trigger = inspector.getByRole("button", { name: "执行阶段" })
    await trigger.press("Enter")
    const panel = page.locator(".detail-subpanel[data-open]")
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
    assert.ok((await panel.boundingBox())!.height < 490)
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

  it("手机阶段面板完整显示，必需批次未交付时阻止人工验收", async (t) => {
    const { page, task, inspector, req, openTask } = await fixture(t, true)
    for (let revision = 1; revision <= 5; revision++) {
      await req("POST", "/streams/" + task.streamId + "/stage", { expectedStageRevision: revision, action: "advance" })
    }
    await req("POST", "/tasks/" + task.id + "/batches", { title: "整理采访照片", required: true }, 201)
    await openTask()
    await inspector.getByRole("button", { name: "执行阶段" }).click()
    const panel = page.locator(".detail-subpanel[data-open]")
    await panel.getByText(/必需批次待交付/).waitFor()
    assert.ok(await panel.getByRole("button", { name: "推进至人工验收" }).isDisabled())
    await inView(panel)
    await shot(page, "editor-blocked-dark")
  })
})
