import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it, type TestContext } from "node:test"
import type { Canvas, LayoutPatch, Project } from "../packages/shared/src"
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright"
import { root } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import { setup, snapshot } from "./support"
import { artAssets, headerLayers } from "./art-assets.mjs"

/** Base UI Select: open the trigger by its label, then choose the option. */
async function pick(page: Page, label: string, option: string) {
  await page.getByLabel(label, { exact: true }).click()
  await page.getByRole("option", { name: option, exact: true }).click()
  await page.getByRole("listbox").waitFor({ state: "hidden" })
}
const requirementRow = (page: Page, title: string) =>
  page.getByRole("group", { name: "按需求聚焦", exact: true }).getByText(title, { exact: true }).locator("..")

const activeRequirement = (page: Page) =>
  page.getByRole("group", { name: "按需求聚焦", exact: true }).locator('[aria-current="location"] span').first()

const boardTools = (page: Page, name: "筛选" | "尺寸") =>
  page.getByRole("group", { name: "看板工具" }).getByRole("button", { name, exact: true }).click()

const shown = async (trigger: Locator) => (await trigger.innerText()).trim()

async function chooseDockItem(
  page: Page,
  name: "停靠到左侧" | "停靠到右侧" | "工作台设置",
  dock = page.getByRole("navigation", { name: "工作台导航" }),
) {
  await dock.getByRole("button", { name: "更多", exact: true }).click()
  await page.getByRole("menu").getByRole("menuitem", { name, exact: true }).click()
}

async function openCanvasAtActualSize(page: Page, space: string) {
  await page.addInitScript((id) => {
    localStorage.setItem("remy.space", id)
    localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: 1 }))
  }, space)
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.goto("/canvas")
}

describe("8 · 浏览器工作台交互", () => {
  let dist: string, browser: Browser
  before(async () => {
    dist = mkdtempSync(join(tmpdir(), "remy-browser-"))
    const web = join(root, "apps/web")
    const vite = createRequire(join(web, "package.json"))("vite")
    await vite.build({ root: web, logLevel: "silent", build: { outDir: dist } })
    browser = await chromium.launch()
  })
  after(async () => {
    await browser?.close()
    rmSync(dist, { recursive: true, force: true })
  })
  async function workbench(t: TestContext, deviceScaleFactor = 1) {
    let context: BrowserContext | undefined
    let server: ReturnType<typeof listen> | undefined
    // Shut down browser requests before setup's database cleanup runs.
    t.after(async () => {
      await context?.close()
      if (server?.listening) await new Promise<void>((resolve) => server!.close(() => resolve()))
    })
    const api = setup(t, true)
    server = listen(api.db, 0, dist)
    await once(server, "listening")
    const addr = server.address()
    assert.ok(addr && typeof addr !== "string")
    const baseURL = "http://127.0.0.1:" + addr.port
    context = await browser.newContext({
      baseURL, deviceScaleFactor,
      viewport: { width: 1600, height: 960 },
    })
    const page = await context.newPage()
    context.setDefaultTimeout(8000)
    return { ...api, page }
  }

  it("项目图标可选分类 Emoji 或调色线条图标，冷藏室共用标记和属性", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "分类项目" }, 201)
    const item = await req("POST", "/nodes", {
      nodeKind: "task", projectId: project.id, title: "分类卡片", cardColor: "success", icon: "🍜",
    }, 201)
    await page.goto("/board?project=" + project.id)
    const settings = page.getByRole("button", { name: "分类项目 · 项目设置" })
    await settings.click()
    const edit = page.getByRole("dialog", { name: "编辑项目" })
    const picker = edit.getByRole("button", { name: "选择图标" })
    await picker.locator("svg.lucide-briefcase").waitFor()
    await picker.click()
    const options = page.locator('[data-slot="popover-content"][data-open]')
    await options.getByRole("button", { name: "自然" }).click()
    await options.getByRole("button", { name: "🌈" }).click()
    assert.equal(await edit.getByLabel("项目图标").inputValue(), "🌈")
    await options.getByRole("button", { name: "star", exact: true }).click()
    await options.getByLabel("自选图标颜色").fill("#ab1256")
    await page.keyboard.press("Escape")
    await edit.getByLabel("自选项目颜色").fill("#235689")
    await edit.getByRole("button", { name: "保存项目" }).click()
    await edit.waitFor({ state: "hidden" })
    const section = page.locator(`section[data-project-key="${project.id}"]`)
    await section.locator('header .lucide-star[style*="171, 18, 86"]').waitFor()
    const header = section.locator('header[data-project-color="#235689"]')
    await header.waitFor()
    assert.match(await header.evaluate((el) => getComputedStyle(el).backgroundImage), /linear-gradient/)
    assert.notEqual(await header.locator(".project-label").evaluate((el) => getComputedStyle(el).color),
      await header.evaluate((el) => getComputedStyle(el).color))
    const surface = await section.locator(".task-card").evaluate((el) => getComputedStyle(el).getPropertyValue("--signal-end"))
    await page.getByRole("button", { name: "冷藏室", exact: true }).click()
    const cryo = page.getByRole("region", { name: "冷藏室" })
    const row = cryo.getByRole("listitem").filter({ hasText: item.title })
    await row.getByText("🍜", { exact: true }).waitFor()
    assert.equal(await row.locator("[data-project-color]").count(), 0)
    assert.equal(await row.evaluate((el) => getComputedStyle(el).getPropertyValue("--signal-end")), surface)
    const actions = row.getByRole("group", { name: "卡片操作 · " + item.title })
    assert.ok((await actions.boundingBox())!.y > (await row.locator(".task-title").boundingBox())!.y)
    await actions.getByRole("button", { name: "定位" }).waitFor()
    await row.locator('[data-card-color="success"]').waitFor()
    await actions.getByRole("button", { name: "卡片属性 · " + item.title }).click()
    const version = page.getByLabel("演进版本")
    const savedVersion = page.waitForRequest((r) => r.method() === "PATCH" && r.url().endsWith("/nodes/" + item.id))
    await version.fill("v2")
    await version.press("Tab")
    assert.equal((await savedVersion).headers()["x-remy-scope"], "all")
    await page.getByRole("radio", { name: "跟随项目（默认）", exact: true }).click()
    await row.locator('[data-card-color]').waitFor({ state: "detached" })
    await page.keyboard.press("Escape")
    const saved = (await req("GET", "/nodes/" + item.id)).node
    assert.equal(saved.cardColor, null)
    assert.equal(saved.targetVersion, "v2")
    assert.equal(saved.icon, "🍜")
  })

  it("图标在标题首行居中，长标题最多两行，续行从图标左边缘开始", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "标题换行" }, 201)
    const items = []
    for (const icon of ["🍜", "compass"]) {
      items.push(await req("POST", "/nodes", {
        nodeKind: "task", icon, projectId: project.id, title: "检查图标与首行文字的排版".repeat(6),
        x: 420, y: 240 + items.length * 140, importance: 3, urgency: 3,
      }, 201))
    }
    await openCanvasAtActualSize(page, project.id)
    for (const view of ["canvas", "board"]) {
      if (view === "board") await page.goto("/board?project=" + project.id)
      for (const item of items) {
        const card = view === "canvas" ? page.getByTestId("rf__node-" + item.id) :
          page.locator(`[data-slot=kanban-item][data-value="${item.id}"]`)
        const layout = await card.locator(".task-title .line-clamp-2").evaluate(async (label) => {
          await document.fonts.ready
          const glyph = label.firstElementChild!.getBoundingClientRect()
          const text = document.createRange()
          text.selectNodeContents(label.lastChild!)
          const [first, second] = text.getClientRects()
          const line = parseFloat(getComputedStyle(label).lineHeight)
          return {
            center: glyph.top + glyph.height / 2 - (label.getBoundingClientRect().top + line / 2),
            indent: second.left - glyph.left, inline: first.left >= glyph.right,
            lines: label.clientHeight / line, clipped: label.scrollHeight > label.clientHeight,
          }
        })
        assert.ok(Math.abs(layout.center) <= 1 && Math.abs(layout.indent) <= 1, JSON.stringify({ view, icon: item.icon, layout }))
        assert.ok(layout.inline && layout.clipped && Math.abs(layout.lines - 2) < 0.1)
      }
    }
  })

  it("标题键盘拖动能真正落下并保存同列顺序", async (t) => {
    const { page, req, make } = await workbench(t)
    const project = await req("POST", "/projects", { name: "键盘排序" }, 201)
    const a = await make("task", "第一张", project.id)
    const b = await make("task", "第二张", project.id)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/board?project=" + project.id)
    await page.getByRole("button", { name: a.title, exact: true }).press("Space")
    await page.locator(".task-card[inert]").waitFor()
    const filter = page.getByLabel("项目筛选", { exact: true })
    assert.ok(await filter.evaluate((el) => el.closest("[inert]") !== null))
    // dnd-kit 在下一轮事件循环才注册拖动期间的键盘监听，此时预览可能已出现。
    await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
    await page.keyboard.press("ArrowDown")
    await page.locator(`[data-slot=kanban-item][data-value="${b.id}"] + [data-value="${a.id}"]`).waitFor()
    const response = page.waitForResponse("**/api/board/moves")
    await page.keyboard.press("Space")
    assert.ok((await response).ok())
    assert.equal(await shown(filter), project.name)
    assert.ok(await filter.evaluate((el) => el.closest("[inert]") === null))
    const board = await req("GET", "/board?track=global&filter=" + project.id)
    assert.deepEqual(board.tasks.map((n: { id: string }) => n.id), [b.id, a.id])
    assert.equal(await page.locator(".inspector-frame").count(), 0)
  })

  it("卡片紧急度胶囊和优先级角标不遮标题，属性拖动只写一次，详情可设可调色图标", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "外观", color: "#234567", icon: "🍳" }, 201)
    const task = await req("POST", "/nodes", {
      title: "卡片显示样式", nodeKind: "task", projectId: project.id, x: 330, y: 260,
    }, 201)
    const writes: unknown[] = []
    page.on("request", (request) => {
      if (request.method() === "PATCH" && request.url().endsWith("/nodes/" + task.id))
        writes.push(request.postDataJSON())
    })
    await openCanvasAtActualSize(page, project.id)
    const face = page.getByTestId("rf__node-" + task.id).locator(".flow-face")
    const checkSignals = async (card: Locator, board = false) => {
      const data = await card.evaluate((el, board) => {
        const box = el.getBoundingClientRect()
        const pill = el.querySelector("[data-urgency]")!
        const rect = pill.getBoundingClientRect()
        const badge = el.querySelector(".signal-priority")!.getBoundingClientRect()
        const title = el.querySelector(".task-title")!.getBoundingClientRect()
        return {
          width: rect.width, height: rect.height, radius: parseFloat(getComputedStyle(pill).borderRadius),
          inset: rect.left > box.left && rect.top > (board ? box.top : badge.bottom) && rect.bottom < box.bottom,
          floating: badge.top < box.top && badge.bottom > box.top && (board
            ? badge.left >= title.right && badge.right >= box.right - 2
            : badge.left <= rect.left && badge.right <= title.left),
          overflow: getComputedStyle(el).overflow, color: getComputedStyle(el).getPropertyValue("--signal-end"),
          background: getComputedStyle(el.querySelector(".signal-paint") ?? el).backgroundImage,
        }
      }, board)
      assert.equal(data.width, board ? 8 : 12)
      assert.match(data.background, /linear-gradient/)
      assert.ok(data.height >= 14 && data.radius >= data.width / 2 && data.inset && data.floating, JSON.stringify(data))
      assert.equal(data.overflow, "visible")
      return data.color
    }
    await face.locator("[data-urgency]").waitFor()
    assert.equal(await face.locator("[data-card-color], [data-project-color], .signal-bars").count(), 0)
    const defaultColor = await face.evaluate((el) => getComputedStyle(el.querySelector(".signal-paint") ?? el).backgroundImage)
    await face.getByRole("button", { name: "卡片属性 · " + task.title }).click()
    const grid = page.getByRole("group", { name: "拖动调整重要度和紧急度" })
    // Wait for the popover to settle before using the pad's screen coordinates.
    await grid.hover()
    const rect = (await grid.boundingBox())!
    await page.mouse.move(rect.x + 4, rect.y + rect.height - 5)
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width - 5, rect.y + 5, { steps: 9 })
    assert.deepEqual(writes, [])
    await page.mouse.up()
    await face.locator('[data-urgency="6"]').waitFor()
    assert.deepEqual(writes, [{ importance: 6, urgency: 6 }])
    assert.equal(await face.locator(".signal-priority").innerText(), "S")
    assert.equal(await page.locator(".canvas-inspector, .react-flow__node.selected").count(), 0)
    await page.getByLabel("自选卡片颜色").fill("#202030")
    await face.locator('[data-card-color="#202030"]').waitFor()
    const darkestChannel = await face.evaluate((el) => {
      const paint = el.querySelector(".signal-paint") ?? el
      const end = getComputedStyle(paint).getPropertyValue("--signal-end") || getComputedStyle(el).getPropertyValue("--signal-end")
      const ctx = document.createElement("canvas").getContext("2d")!
      ctx.fillStyle = end || getComputedStyle(paint).backgroundColor
      ctx.fillRect(0, 0, 1, 1)
      return Math.min(...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3))
    })
    assert.ok(darkestChannel >= 218, "深色自选色在浅色主题下也应呈现明亮的浅底")
    await page.getByLabel("自选卡片颜色").fill("#ab12cd")
    await face.locator('[data-card-color="#ab12cd"]').waitFor()
    const color = await checkSignals(face)
    assert.notEqual(await face.evaluate((el) => getComputedStyle(el.querySelector(".signal-paint") ?? el).backgroundImage), defaultColor)
    assert.doesNotMatch(String(color), /171,\s*18,\s*205/)
    await page.keyboard.press("Escape")
    await grid.waitFor({ state: "hidden" })
    await face.getByRole("button", { name: "编辑", exact: true }).click()
    await page.getByRole("button", { name: "设置卡片图标" }).click()
    await page.getByRole("button", { name: "rocket", exact: true }).click()
    await page.getByLabel("自选图标颜色").fill("#cb1234")
    await face.locator('.lucide-rocket[style*="203, 18, 52"]').waitFor()
    await page.goto("/board?project=" + project.id)
    const card = page.locator(`[data-value="${task.id}"] .task-card`)
    await card.locator(".lucide-rocket").waitFor()
    assert.equal(await checkSignals(card, true), color)
    await boardTools(page, "尺寸")
    await page.getByRole("button", { name: "紧凑", exact: true }).click()
    assert.equal(await checkSignals(card, true), color)
    await page.getByRole("button", { name: "标准", exact: true }).click()
    await card.getByRole("button", { name: "卡片属性 · " + task.title }).click()
    await grid.waitFor()
    await pick(page, "紧急度", "很低")
    await card.locator('[data-urgency="1"]').waitFor()
    assert.equal(await page.locator(".task-card[inert], .inspector-frame").count(), 0)
  })

  it("后厨拖动项目行插入排序，隐藏项目保位，跨标签页同步且刷新后保留顺序", async (t) => {
    const { page, req } = await workbench(t)
    const names = ["甲", "乙", "丙"]
    const projects: string[] = []
    for (const name of names) {
      const p = await req("POST", "/projects", { name }, 201)
      projects.push(p.id)
      await req("POST", "/nodes", { nodeKind: "task", title: "测试" + name, projectId: p.id, urgency: name === "乙" ? 0 : 5 }, 201)
    }
    const original = (await req("GET", "/projects")).map((p: Project) => p.id)
    await page.goto("/board")
    const other = await page.context().newPage()
    await other.goto("/board")
    await other.getByRole("button", { name: "丙 · 项目设置" }).waitFor()
    const rows = page.locator("section[data-project-key]")
    const order = async () => (await rows.evaluateAll((elements) =>
      elements.map((el) => el.getAttribute("data-project-key")!))).filter((key) => projects.includes(key))
    const header = (id: string) => page.locator(`section[data-project-key="${id}"] > header`)
    const dragProject = async (from: string, to: string) => {
      const handle = header(from).locator(".project-label")
      await handle.scrollIntoViewIfNeeded()
      await header(to).scrollIntoViewIfNeeded()
      const target = (await header(to).boundingBox())!
      await handle.hover()
      await page.mouse.down()
      await page.mouse.move(target.x + 60, target.y + target.height / 2, { steps: 16 })
      await page.mouse.up()
    }
    await header(projects[2]).waitFor()
    assert.equal(await page.getByRole("button", { name: /上移项目|下移项目/ }).count(), 0)
    assert.ok((await header(projects[0]).boundingBox())!.height >= 36)
    assert.deepEqual(await order(), projects)
    const filter = page.getByText("S/P0/P1", { exact: true })
    await filter.click()
    assert.deepEqual(await order(), [projects[0], projects[2]])
    await dragProject(projects[2], projects[0])
    // dnd-kit suppresses clicks for 50 ms after releasing a drag to avoid accidental activation.
    await page.waitForTimeout(80)
    await filter.click()
    assert.deepEqual(await order(), [...projects].reverse())
    const otherRows = other.locator("section[data-project-key]").filter({ hasText: /测试[甲乙丙]/ })
    await otherRows.first().getByRole("button", { name: "丙 · 项目设置" }).waitFor()
    await dragProject(projects[2], projects[0])
    assert.deepEqual(await order(), [projects[1], projects[0], projects[2]])
    assert.equal(await rows.last().getAttribute("data-project-key"), "none")
    await otherRows.last().getByRole("button", { name: "丙 · 项目设置" }).waitFor()
    await other.getByRole("button", { name: "乙 · 项目设置" }).click()
    const dialog = other.getByRole("dialog", { name: "编辑项目" })
    await dialog.getByLabel("项目名").fill("改名的乙")
    await dialog.getByRole("button", { name: "保存项目" }).click()
    await other.getByRole("button", { name: "改名的乙 · 项目设置" }).waitFor()
    await other.close()
    await page.reload()
    await header(projects[1]).getByRole("button", { name: "改名的乙 · 项目设置" }).waitFor()
    assert.deepEqual(await order(), [projects[1], projects[0], projects[2]])
    assert.deepEqual((await req("GET", "/projects")).map((p: Project) => p.id), original)
  })

  it("卡片执行日志按需读取，主线换列后仍能操作并把焦点还给新卡片", async (t) => {
    const { page, req, make } = await workbench(t)
    const project = await req("POST", "/projects", { name: "按需加载" }, 201)
    const task = await make("task", "跟进换列", project.id)
    await make("task", "不打开的任务", project.id)
    const requests: string[] = []
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname
      if (/^\/api\/tasks\/[^/]+\/(process|t3)$/.test(path)) requests.push(path)
    })
    await page.goto("/board?project=" + project.id)
    const trigger = page.getByRole("button", { name: "执行日志 · " + task.title })
    const original = await trigger.elementHandle()
    assert.deepEqual(requests, [])
    await trigger.press("Enter")
    const log = page.getByRole("dialog", { name: "执行日志" })
    const panel = log.getByRole("tabpanel")
    await panel.getByRole("button", { name: "推进至规划" }).waitFor()
    assert.deepEqual(requests.sort(), ["/api/tasks/" + task.id + "/process", "/api/tasks/" + task.id + "/t3"])
    const complete = panel.getByRole("button", { name: "直接完成" })
    await complete.click()
    const confirm = page.getByRole("alertdialog", { name: "直接完成此 Task？" })
    await confirm.waitFor()
    await page.keyboard.press("Escape")
    await confirm.waitFor({ state: "hidden" })
    await complete.and(page.locator(":focus")).waitFor()
    for (const stage of ["规划", "方案评审", "开发"]) {
      await panel.getByRole("button", { name: "推进至" + stage }).click()
    }
    await panel.getByRole("button", { name: "推进至代码评审" }).waitFor()
    await page.locator(`[data-column-id="global_build"] [data-value="${task.id}"]`).waitFor()
    assert.equal(await original!.evaluate((el) => el.isConnected), false)
    await panel.getByRole("button", { name: /轮次历史/ }).click()
    await panel.getByRole("list", { name: "轮次历史" }).waitFor()
    await page.keyboard.press("Escape")
    await trigger.and(page.locator(":focus")).waitFor()
    assert.equal(await page.locator(".inspector-frame").count(), 0)
  })

  it("从澄清直接拖到已完成和详情直接完成均走独立命令，取消不写入", async (t) => {
    const { page, req, make } = await workbench(t)
    await page.setViewportSize({ width: 2000, height: 960 })
    const project = await req("POST", "/projects", { name: "直接交付" }, 201)
    const task = await make("task", "拖入完成列", project.id)
    const other = await make("task", "详情完成", project.id)
    await page.goto("/board?project=" + project.id)
    const target = page.locator('[data-column-id="global_done"] .lane')
    const dialog = page.getByRole("alertdialog", { name: "直接完成此 Task？" })
    const confirm = dialog.getByRole("button", { name: "直接完成", exact: true })
    for (const cancel of [true, false]) {
      const title = page.getByRole("button", { name: task.title, exact: true })
      await title.hover()
      const box = (await target.boundingBox())!
      await page.mouse.down()
      await page.mouse.move(box.x + box.width / 2, box.y + 18, { steps: 15 })
      await target.getByText(task.title, { exact: true }).waitFor()
      await page.mouse.up()
      await dialog.waitFor()
      if (cancel) {
        await dialog.getByRole("button", { name: "取消" }).click()
        await page.locator('[data-column-id="global_inbox"]').getByText(task.title, { exact: true }).waitFor()
        assert.equal((await req("GET", "/nodes/" + task.id)).node.stageRevision, 1)
      } else {
        const response = page.waitForResponse("**/api/board/moves")
        await confirm.click()
        assert.equal((await response).request().postDataJSON().action, "complete")
        await target.locator('[data-stage="completed"]').waitFor()
      }
    }
    await page.getByRole("button", { name: other.title, exact: true }).click()
    await page.getByRole("button", { name: "执行日志", exact: true }).click()
    await page.getByRole("button", { name: "直接完成", exact: true }).click()
    const response = page.waitForResponse("**/api/streams/" + other.streamId + "/stage")
    await confirm.click()
    assert.equal((await response).request().postDataJSON().action, "complete")
    for (const id of [task.id, other.id]) {
      const process = await req("GET", "/tasks/" + id + "/process")
      assert.equal(process.history.at(-1).summary, "从澄清直接完成")
      assert.equal(process.node.status, "completed")
    }
  })

  it("跨列预览后在标题处松手，顺序回到原状且移动请求为零", async (t) => {
    const { page, db, req } = await workbench(t)
    const original = (await req("GET", "/board?track=global&filter=all")).tasks.find((n: { title: string }) => n.title === "准备周五复盘提纲")
    await req("PATCH", "/nodes/" + original.id, { cardColor: "primary" })
    const writes: string[] = []
    page.on("request", (r) => {
      if (
        r.method() === "POST" &&
        new URL(r.url()).pathname === "/api/board/moves"
      )
        writes.push(r.postData() ?? "")
    })
    await page.goto("/board")
    const board = page.locator('[data-board-scroll]')
    const handle = board.getByRole("button", {
      name: "准备周五复盘提纲",
      exact: true,
    })
    await handle.waitFor()
    const lists = () =>
      board
        .locator('section[data-project-key] [data-slot="kanban-column"]')
        .evaluateAll((cols) =>
          cols.map((c) =>
            [...c.querySelectorAll('[data-slot="kanban-item"]')].map((n) =>
              n.getAttribute("data-value"),
            ),
          ),
        )
    const sourceCard = board.locator(`[data-slot=kanban-item][data-value="${original.id}"] .task-card`)
    await handle.hover()
    await sourceCard.waitFor()
    const before = await lists(),
      database = snapshot(db)
    const target = sourceCard.locator('xpath=ancestor::section[@data-project-key]').locator('[data-column-id="global_plan"]')
    const point = async (locator: Locator) => {
      const box = await locator.boundingBox()
      assert.ok(box)
      return [box.x + box.width / 2, box.y + box.height / 2] as const
    }
    await page.mouse.move(...(await point(handle)))
    await page.mouse.down()
    await page.mouse.move(...(await point(target.locator(".lane").first())), {
      steps: 12,
    })
    await target
      .getByRole("button", { name: "准备周五复盘提纲", exact: true })
      .waitFor()
    const overlay = page.locator(".task-card[inert]")
    assert.equal(await overlay.count(), 1)
    assert.equal(await overlay.evaluate((el) => getComputedStyle(el).transform), "none")
    assert.equal(await sourceCard.evaluate((el) => getComputedStyle(el).transform), "none")
    assert.equal(await sourceCard.locator(".stage-art").count(), 0)
    assert.ok(Math.abs((await overlay.boundingBox())!.height - (await sourceCard.boundingBox())!.height) <= 8)
    assert.equal(await overlay.locator(".stage-art").count(), 0)
    assert.ok(await overlay.locator("button.task-title").isDisabled())
    assert.equal(await overlay.evaluate((el) => getComputedStyle(el).borderColor),
      await sourceCard.evaluate((el) => getComputedStyle(el).borderColor))
    await page.mouse.move(
      ...(await point(page.getByRole("heading", { name: "后厨看板" }))),
      { steps: 8 },
    )
    await page.mouse.up()
    await overlay.waitFor({ state: "detached" })
    assert.deepEqual(await lists(), before)
    assert.deepEqual(writes, [])
    assert.deepEqual(snapshot(db), database)

    const columnHandle = page.locator('[data-board-header] [data-slot=kanban-column-handle]').first()
    const [x, y] = await point(columnHandle)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 12, y + 12, { steps: 4 })
    const columnPreview = page.locator("[data-column-preview]")
    await columnPreview.waitFor()
    assert.equal(await columnPreview.evaluate((el) => el.inert), true)
    assert.equal(await columnPreview.getAttribute("aria-hidden"), "true")
    await page.keyboard.press("Escape")
    await page.mouse.up()
    await columnPreview.waitFor({ state: "detached" })
    await sourceCard.locator("button.task-title:enabled").waitFor()
    // The panel padding outside SignalRow should also open the task.
    const box = (await sourceCard.boundingBox())!
    await sourceCard.click({ position: { x: 3, y: box.height / 2 } })
    await page.getByRole("complementary", { name: "Task 详情" }).waitFor()
  })

  it("调整列顺序期间锁定项目行，写入完成后恢复整卡交互", async (t) => {
    const { page, req } = await workbench(t)
    const path = "/board?track=global&filter=all"
    const columnIds = (await req("GET", path)).columns.map((column: { id: string }) => column.id)
    const release = Promise.withResolvers<void>()
    await page.route("**/api/board/columns/order", async (route) => {
      await release.promise
      await route.continue()
    })
    await page.goto("/board")
    const header = page.locator("[data-board-header]")
    const row = page.locator("section[data-project-key]").first()
    const handle = header.locator("[data-slot=kanban-column-handle]").first()
    const target = header.locator("[data-column-id]").nth(1)
    await handle.hover()
    const box = (await target.boundingBox())!
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 })
    await page.locator("[data-column-preview]").waitFor()
    const expected = [columnIds[1], columnIds[0], ...columnIds.slice(2)]
    const request = page.waitForRequest("**/api/board/columns/order")
    const response = page.waitForResponse("**/api/board/columns/order")
    try {
      assert.ok(await row.evaluate((el) => el.inert))
      await page.mouse.up()
      assert.deepEqual((await request).postDataJSON().columnIds, expected)
      await page.locator("[data-column-preview]").waitFor({ state: "detached" })
      assert.ok(await row.evaluate((el) => el.inert))
      assert.ok(await row.locator("button.task-title").first().isDisabled())
    } finally {
      release.resolve()
    }
    assert.ok((await response).ok())
    await row.locator("button.task-title:enabled").first().waitFor()
    for (const region of [header, row]) {
      const actual = await region.locator("[data-column-id]").evaluateAll((cols) => cols.map((col) => col.dataset.columnId))
      assert.deepEqual(actual, expected)
    }
    assert.deepEqual((await req("GET", path)).columns.map((column: { id: string }) => column.id), expected)
  })

  it("拖动中后台推进阶段时保留预览，松手后不再提交过期移动", async (t) => {
    const { page, req, make } = await workbench(t)
    const project = await req("POST", "/projects", { name: "策划组" }, 201)
    const task = await make("task", "核对客户回访", project.id)
    let external = 0
    await page.route("**/api/changes", (route) => route.fulfill({ json: { external, threads: null, cryo: null } }))
    const writes: string[] = []
    page.on("request", (r) => {
      if (r.url().endsWith("/board/moves")) writes.push(r.url())
    })
    await page.goto("/board?project=" + project.id)
    const row = page.locator(`section[data-project-key="${project.id}"]`)
    const plan = row.locator('[data-column-id="global_plan"]')
    await row.locator("button.task-title").hover()
    const box = (await plan.boundingBox())!
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y + 25, { steps: 12 })
    const preview = plan.locator('.task-card[data-stage="clarify"]')
    await preview.waitFor()
    await req("POST", "/streams/" + task.streamId + "/stage", {
      action: "advance", expectedStageRevision: task.stageRevision,
    })
    external++
    await page.locator('[data-board-header] [data-column-id="global_plan"]').getByText("1", { exact: true }).waitFor()
    assert.ok(await preview.isVisible())
    await page.mouse.up()
    await page.getByText("看板已更新，请刷新后重新拖动").waitFor()
    await plan.locator('.task-card[data-stage="plan"]').waitFor()
    assert.deepEqual(writes, [])
  })

  for (const confirm of [false, true]) {
    it(confirm ? "人工验收期间源列新增任务，确认后拒绝过期移动" : "拖动中空目标列插入同项目隐藏任务，松手零写入", async (t) => {
      const { page, req, make } = await workbench(t)
      const project = await req("POST", "/projects", { name: "校验拖动" }, 201)
      const task = await req("POST", "/nodes", {
        nodeKind: "task", title: "待移动", projectId: project.id, urgency: 5,
      }, 201)
      const advance = async (id: string, steps: number) => {
        for (let revision = 1; revision <= steps; revision++)
          await req("POST", "/streams/" + id + "/stage", { action: "advance", expectedStageRevision: revision })
      }
      if (confirm) await advance(task.streamId, 6)
      let external = 0
      await page.route("**/api/changes", (route) => route.fulfill({ json: { external, threads: null, cryo: null } }))
      const writes: string[] = []
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/board/moves") writes.push(request.method())
      })
      await page.goto("/board?project=" + project.id)
      const row = page.locator(`section[data-project-key="${project.id}"]`)
      const from = confirm ? "global_accept" : "global_inbox"
      const to = confirm ? "global_done" : "global_plan"
      const target = row.locator(`[data-column-id="${to}"]`)
      const source = row.locator(`[data-column-id="${from}"]`)
      if (confirm) await target.evaluate((el) => el.scrollIntoView({ inline: "end" }))
      else await page.getByRole("button", { name: "S/P0/P1" }).click()
      await source.locator("button.task-title").hover()
      assert.equal(await target.locator(".task-card").count(), 0)
      const box = (await target.boundingBox())!
      await page.mouse.down()
      await page.mouse.move(box.x + box.width / 2, box.y + 25, { steps: 12 })
      await target.getByText(task.title, { exact: true }).waitFor()
      if (confirm) {
        await page.mouse.up()
        await page.getByRole("alertdialog", { name: "验收并完成此 Task？" }).waitFor()
      }
      const other = await make("task", "后台插入", project.id)
      await advance(other.streamId, confirm ? 6 : 1)
      external++
      const column = confirm ? from : to
      await page.locator(`[data-board-header] [data-column-id="${column}"]`).getByText(confirm ? "2" : "1", { exact: true }).waitFor()
      if (confirm) await page.getByRole("button", { name: "验收通过" }).click()
      else await page.mouse.up()
      await page.getByText("看板已更新，请刷新后重新拖动").waitFor()
      await source.getByText(task.title, { exact: true }).waitFor()
      if (confirm) await source.getByText(other.title, { exact: true }).waitFor()
      else {
        assert.equal(await target.locator(".task-card").count(), 0)
        await page.getByRole("button", { name: "S/P0/P1" }).click()
        await target.getByText(other.title, { exact: true }).waitFor()
      }
      assert.deepEqual(writes, [])
    })
  }

  for (const { scenario, custom, cancel } of [
    { scenario: "切换到自定义模板", custom: false, cancel: false },
    { scenario: "切换到全局模板", custom: true, cancel: false },
    { scenario: "目标列新增任务后取消", custom: false, cancel: true },
  ]) {
    it("人工验收期间" + scenario + "，不提交移动且保留最新任务", async (t) => {
      const { page, req, make } = await workbench(t)
      const project = await req("POST", "/projects", { name: "验收测试" }, 201)
      const modePath = "/projects/" + project.id + "/board-mode"
      if (custom) await req("PUT", modePath, { mode: "custom" })
      const createTask = async (title: string, completed = false) => {
        const task = await make("task", title, project.id)
        for (let revision = 1; revision <= 6; revision++)
          await req("POST", "/streams/" + task.streamId + "/stage", { action: "advance", expectedStageRevision: revision })
        if (completed)
          await req("POST", "/streams/" + task.streamId + "/stage", { action: "accept", expectedStageRevision: 7 })
        return task
      }
      const task = await createTask("待人工验收")
      if (cancel) await createTask("原有完成任务", true)
      const track = custom ? "project" : "global"
      const board = await req("GET", "/board?track=" + track + "&filter=" + project.id)
      const done = board.columns.find((column: { boundStages: string[] }) => column.boundStages.includes("completed"))
      let external = 0
      await page.route("**/api/changes", (route) => route.fulfill({ json: { external, threads: null, cryo: null } }))
      const writes: string[] = []
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/board/moves") writes.push(request.method())
      })
      await page.goto("/board?project=" + project.id)
      const area = page.locator("[data-board-scroll]")
      const target = area.locator(`.board-lane[data-column-id="${done.id}"]`)
      const card = area.locator(`[data-slot=kanban-item][data-value="${task.id}"]`)
      await target.evaluate((el) => el.scrollIntoView({ inline: "end" }))
      await card.locator("button.task-title").hover()
      const box = (await target.locator(".lane").boundingBox())!
      await page.mouse.down()
      await page.mouse.move(box.x + box.width / 2, box.y + 20, { steps: 12 })
      await target.getByText(task.title, { exact: true }).waitFor()
      await page.mouse.up()
      const dialog = page.getByRole("alertdialog", { name: "验收并完成此 Task？" })
      await dialog.waitFor()
      if (cancel) {
        await createTask("后台完成任务", true)
        external++
        await target.getByText("后台完成任务", { exact: true }).waitFor()
        await dialog.getByRole("button", { name: "取消" }).click()
      } else {
        await req("PUT", modePath, { mode: custom ? "global" : "custom" })
        external++
        await target.waitFor({ state: "detached" })
        await area.locator(custom ? "[data-board-header]" : ".board-lane > header").first().waitFor()
        await card.locator('[data-stage="human_accept"]').waitFor()
        await dialog.getByRole("button", { name: "验收通过" }).click()
      }
      await dialog.waitFor({ state: "hidden" })
      assert.deepEqual(writes, [])
      assert.equal((await req("GET", "/nodes/" + task.id)).node.stage, "human_accept")
      assert.ok(await card.locator('[data-stage="human_accept"]').isVisible())
      if (cancel) {
        assert.ok(await area.locator('[data-column-id="global_accept"]').getByText(task.title, { exact: true }).isVisible())
        assert.ok(await target.getByText("原有完成任务", { exact: true }).isVisible())
        assert.ok(await target.getByText("后台完成任务", { exact: true }).isVisible())
        assert.equal(await target.locator(".task-card").count(), 2)
      }
    })
  }

  it("紧凑档展示停滞天数，零匹配空态清除项目、需求聚焦和快捷筛选", async (t) => {
    const { page, db, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "检查停滞" }, 201)
    const parent = await req("POST", "/nodes", { nodeKind: "requirement", title: "待跟进需求", projectId: project.id }, 201)
    const task = await req("POST", "/requirements/" + parent.id + "/tasks", { title: "需要再跟进" }, 201)
    const stalledAt = new Date(Date.now() - 9 * 86_400_000).toISOString()
    db.prepare("UPDATE nodes SET last_progress_at=? WHERE id=?").run(stalledAt, task.id)
    await page.goto("/board?project=" + project.id)
    const board = page.locator("[data-board-scroll]")
    const card = board.locator(`[data-slot=kanban-item][data-value="${task.id}"]`)
    await card.getByText("9 天", { exact: true }).waitFor()
    assert.equal(await card.locator(".lineage-chip").count(), 0)
    await boardTools(page, "尺寸")
    await page.getByRole("button", { name: "紧凑", exact: true }).click()
    const title = card.locator("button.task-title")
    assert.equal(await title.getAttribute("title"), task.title + " · 已停滞 9 天")
    assert.equal(await card.locator(".lineage-chip").count(), 0)
    await title.hover()
    const preview = page.locator("[data-slot=hover-card-content]")
    await preview.getByText("已停滞 9 天", { exact: true }).waitFor()
    await preview.getByText("所属需求 · 待跟进需求", { exact: true }).waitFor()
    await page.keyboard.press("Escape")
    await requirementRow(page, parent.title).click()
    await page.getByText("正在聚焦：" + parent.title).waitFor()
    assert.equal(await shown(page.getByLabel("项目筛选", { exact: true })), project.name)
    await boardTools(page, "筛选")
    await page.getByRole("button", { name: "T3 运行中", exact: true }).click()
    await board.getByText("没有匹配的 Task").waitFor()
    assert.equal(await board.locator("section[data-project-key]").count(), 0)
    await board.getByRole("button", { name: "清除筛选" }).click()
    await title.waitFor()
    assert.equal(await shown(page.getByLabel("项目筛选", { exact: true })), "全部项目")
    assert.equal(await shown(activeRequirement(page)), "全览")
    assert.ok(await page.getByRole("button", { name: "清除筛选" }).isDisabled())
    assert.ok(await board.locator("section[data-project-key]:visible").count() >= 2)
    await boardTools(page, "尺寸")
    await page.getByRole("button", { name: "宽览", exact: true }).click()
    await card.locator(".lineage-chip").getByText(parent.title, { exact: true }).waitFor()
  })

  for (const scale of [150, 60]) {
    it(`${scale}% 缩放后拖列停稳再移动 1px，松手保存列序和同列卡片顺序`, async (t) => {
      const { page, req, make } = await workbench(t)
      await page.setViewportSize({ width: 1600, height: 900 })
      const project = await req("POST", "/projects", { name: "缩放排序" }, 201)
      const a = await make("task", "第一张", project.id)
      const b = await make("task", "第二张", project.id)
      const read = () => req("GET", "/board?track=global&filter=" + project.id)
      const ids = (items: { id: string }[]) => items.map((item) => item.id)
      const [first, second, ...others] = ids((await read()).columns)
      await page.goto("/board?project=" + project.id)
      await boardTools(page, "尺寸")
      const zoom = page.getByRole("button", { name: scale > 100 ? "放大看板" : "缩小看板" })
      for (let i = 0; i < Math.abs(scale - 100) / 10; i++) await zoom.click()
      const board = page.locator("[data-board-scroll]")
      const columns = board.locator("[data-board-header] [data-slot=kanban-column]")
      const handle = columns.first().locator("[data-slot=kanban-column-handle]")
      const left = (await columns.first().boundingBox())!
      const right = (await columns.nth(1).boundingBox())!
      const grip = (await handle.boundingBox())!
      const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      const dx = 2 * scale
      await page.mouse.move(x + 16, y, { steps: 3 })
      await page.locator("[data-column-preview]").waitFor()
      await page.mouse.move(x + dx, y, { steps: 10 })
      await page.mouse.move(x + dx, y + 2)
      await page.waitForFunction((x) => {
        const column = document.querySelector("[data-board-header] [data-column-id]")!
        return Math.abs(column.getBoundingClientRect().x - x) <= 1
      }, right.x)
      const shift = (await columns.first().boundingBox())!.x - left.x
      await page.mouse.move(x + dx + 1, y + 2)
      const [order] = await Promise.all([page.waitForResponse("**/api/board/columns/order"), page.mouse.up()])
      assert.ok(order.ok())
      assert.ok(Math.abs(shift - (right.x - left.x)) <= 1, String(shift))
      const expected = [second, first, ...others]
      assert.deepEqual(order.request().postDataJSON().columnIds, expected)
      assert.deepEqual(ids((await read()).columns), expected)
      await page.locator("[data-column-preview]").waitFor({ state: "detached" })
      assert.deepEqual(await columns.evaluateAll((els) => els.map((el) => el.getAttribute("data-value"))), expected)

      const cards = board.locator("section[data-project-key] [data-slot=kanban-column]").nth(1).locator("[data-slot=kanban-item]")
      const target = (await cards.nth(1).boundingBox())!
      await cards.first().locator("button.task-title").hover()
      await page.mouse.down()
      const tx = target.x + target.width / 2, ty = target.y + target.height / 2
      await page.mouse.move(tx, ty, { steps: 10 })
      await page.locator(".task-card[inert]").waitFor()
      await cards.first().evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)))
      await page.mouse.move(tx + 1, ty)
      const [move] = await Promise.all([page.waitForResponse("**/api/board/moves"), page.mouse.up()])
      assert.ok(move.ok())
      assert.equal(move.request().postDataJSON().afterTaskId, b.id)
      assert.deepEqual(ids((await read()).tasks), [b.id, a.id])
      await page.reload()
      await cards.nth(1).waitFor()
      assert.deepEqual(await cards.evaluateAll((els) => els.map((el) => el.getAttribute("data-value"))), [b.id, a.id])
    })
  }

  it("卡片主体与标题可拖动，空格键拖动，轻点与回车开详情", async (t) => {
    const { page, req, make } = await workbench(t)
    const project = await req("POST", "/projects", { name: "周末菜单" }, 201)
    const task = await make("task", "检查采购单", project.id)
    const moves: string[] = []
    page.on("request", (request) => {
      if (request.url().endsWith("/board/moves")) moves.push(request.postDataJSON().taskId)
    })
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/board?project=" + project.id)
    const item = page.locator(`[data-slot=kanban-item][data-value="${task.id}"]`)
    const title = item.getByRole("button", { name: task.title, exact: true })
    const preview = page.locator(".task-card[inert]")
    const inspector = page.getByRole("complementary", { name: "Task 详情" })
    const center = async (locator: Locator) => {
      const box = (await locator.boundingBox())!
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    const face = (await item.locator(".task-card").boundingBox())!
    const points = [
      await center(title),
      { x: face.x + 20, y: (await title.boundingBox())!.y + 10 },
      { x: face.x + 6, y: face.y + face.height / 2 },
      await center(item.locator(".signal-meta span").first()),
    ]
    for (const { x, y } of points) {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 8, y)
      assert.equal(await preview.count(), 0)
      await page.mouse.move(x + 16, y)
      await preview.waitFor()
      await page.keyboard.press("Escape")
      await preview.waitFor({ state: "detached" })
      // Release after the drag sensor's short-lived click listener has gone.
      await page.waitForTimeout(100)
      await page.mouse.up()
      assert.equal(await inspector.count(), 0)
    }
    const edit = item.getByRole("button", { name: "编辑", exact: true })
    const button = await center(edit)
    await page.mouse.move(button.x, button.y)
    await page.mouse.down()
    await page.mouse.move(button.x + 48, button.y, { steps: 4 })
    assert.equal(await preview.count(), 0)
    await page.mouse.up()
    assert.equal(await inspector.count(), 0)

    const { x, y } = points[0]
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 5, y)
    await page.mouse.up()
    assert.equal(await inspector.getByRole("textbox", { name: "标题", exact: true }).inputValue(), task.title)
    await inspector.getByRole("button", { name: "关闭详情" }).click()
    await inspector.waitFor({ state: "hidden" })
    await title.press("Space")
    await preview.waitFor()
    // dnd-kit 在下一轮事件循环才注册拖动期间的键盘监听，此时预览可能已出现。
    await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
    await page.keyboard.press("Escape")
    await preview.waitFor({ state: "detached" })
    assert.equal(await inspector.count(), 0)
    await title.and(page.locator(":focus")).waitFor()
    await page.keyboard.press("Enter")
    assert.equal(await inspector.getByRole("textbox", { name: "标题", exact: true }).inputValue(), task.title)
    await inspector.getByRole("button", { name: "关闭详情" }).click()
    await inspector.waitFor({ state: "hidden" })
    assert.deepEqual(moves, [])

    const destination = page.locator('[data-value="global_plan"] .lane')
    const target = await center(destination)
    await title.hover()
    await page.mouse.down()
    await page.mouse.move(target.x, target.y, { steps: 10 })
    await destination.locator(`[data-value="${task.id}"]`).waitFor()
    const saved = page.waitForResponse("**/api/board/moves")
    await page.mouse.up()
    assert.ok((await saved).ok())
    await item.locator('.task-card[data-stage="plan"]').waitFor()
    assert.deepEqual(moves, [task.id])
    assert.equal(await inspector.count(), 0)
  })

  it("单行顶栏按可用宽度降级，左右整高导航收放时图标锚点固定", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left", navCollapsed: false })
    await page.goto("/board")
    const dock = page.getByRole("navigation", { name: "工作台导航" })
    const header = page.locator(".pipeline-header")
    const activeRow = dock.getByRole("button", { name: "后厨看板", exact: true })
    const icon = activeRow.locator(".dock-icon img")
    assert.equal((await header.locator(".pipeline-prefix").innerText()).trim(), "全部项目")
    assert.equal(await header.locator(".kitchen svg .scene-depth").count(), 3)
    for (const side of ["left", "right"]) {
      for (const [name, width] of [
        ["折叠浮栏", 64],
        ["展开工作台导航", 272],
      ] as const) {
        await dock.getByRole("button", { name }).click()
        await page.waitForFunction(
          (w) => document.querySelector(".workbench-dock")?.getBoundingClientRect().width === w,
          width,
        )
        const rect = (await dock.boundingBox())!
        assert.equal(rect.y, 12)
        assert.equal(rect.height, 936)
        const glyph = (await icon.boundingBox())!
        assert.equal(glyph.width, 24)
        assert.equal(glyph.x + glyph.width / 2, rect.x + 32)
        const avatar = (await dock.locator(".dock-head img").boundingBox())!
        assert.equal(avatar.width, 40)
        assert.equal(avatar.height, 40)
        assert.equal(avatar.x + avatar.width / 2, rect.x + 32)
        const indicatorX = await activeRow.evaluate((el) =>
          el.getBoundingClientRect().left + parseFloat(getComputedStyle(el, "::before").left))
        assert.equal(indicatorX, rect.x)
        if (width === 272) {
          const label = (await activeRow.locator(".dock-label").boundingBox())!
          assert.ok(label.x >= glyph.x + glyph.width, side)
          const title = (await dock.locator(".dock-head strong").boundingBox())!
          const collapse = (await dock.getByRole("button", { name: "折叠浮栏" }).boundingBox())!
          assert.ok(title.x >= avatar.x + avatar.width && collapse.x >= title.x + title.width, side)
        }
      }
      if (side === "left") {
        await chooseDockItem(page, "停靠到右侧")
        await page.locator('nav[data-side="right"]').waitFor()
      }
    }
    for (const [width, labels, prefix] of [
      [1600, true, true],
      [1100, false, true],
      [905, false, true],
      [790, false, false],
    ] as const) {
      await page.setViewportSize({ width, height: 960 })
      const box = (await header.boundingBox())!
      assert.equal(box.height, 56)
      assert.equal(box.y, 12)
      assert.equal(await header.locator(".pipeline-label").first().isVisible(), labels)
      assert.equal(await header.locator(".pipeline-step").count(), 3)
      assert.equal(await header.locator(".pipeline-prefix").isVisible(), prefix)
      assert.equal(await header.evaluate((el) => getComputedStyle(el).overflow), "visible")
      assert.equal(
        await header.locator("h1").evaluate((el) => getComputedStyle(el).whiteSpace),
        "nowrap",
      )
    }
  })

  it("分组和普通下拉菜单都在输入框下方弹出，左侧对齐并标记当前选项，长列表滚箭不遮挡键盘焦点且不横向溢出", async (t) => {
    const { page, req } = await workbench(t)
    await page.goto("/board")
    for (const label of ["项目筛选", "所属项目"]) {
      if (label === "所属项目") await page.getByRole("button", { name: "新建 Task", exact: true }).click()
      const trigger = page.getByRole("combobox", { name: label, exact: true })
      await trigger.click()
      const popup = page.locator('[data-slot="select-content"][data-open]')
      await popup.waitFor()
      await popup.evaluate((el) => Promise.all(el.getAnimations().map((anim) => anim.finished)))
      const menu = (await popup.boundingBox())!
      const field = (await trigger.boundingBox())!
      assert.equal(field.height, 36, label)
      if (label === "项目筛选") {
        assert.ok(field.width >= 160)
        assert.ok(menu.width >= field.width)
        for (const name of ["UGC 写作助手", "KOC 稿件质检"]) {
          const text = popup.getByRole("option", { name, exact: true }).getByText(name, { exact: true })
          assert.ok(await text.evaluate((el) => {
            const range = document.createRange()
            range.selectNodeContents(el)
            return range.getClientRects().length === 1 && el.scrollWidth <= el.clientWidth
          }), name)
        }
      }
      assert.ok(menu.y >= field.y + field.height, label)
      assert.ok(Math.abs(menu.x - field.x) <= 1, label)
      const selected = popup.getByRole("option", { selected: true })
      assert.equal(await selected.getAttribute("aria-selected"), "true")
      assert.ok(await selected.locator("svg.lucide-check").isVisible())
      // Move highlight away so selected non-highlighted styling is directly verified
      await page.keyboard.press("ArrowDown")
      const style = await selected.evaluate((el) => {
        const s = getComputedStyle(el)
        return { weight: Number(s.fontWeight), bg: s.backgroundColor }
      })
      assert.ok(style.weight >= 500, `${label} selected fontWeight=${style.weight}`)
      assert.notEqual(style.bg, "rgba(0, 0, 0, 0)", `${label} selected background should be tinted`)
      await page.keyboard.press("Escape")
      await popup.waitFor({ state: "hidden" })
    }

    // Long list + narrow viewport: verify no horizontal overflow and scroll arrows never occlude active item
    for (let i = 1; i <= 35; i++) {
      await req("POST", "/projects", {
        name: i === 1 ? "超长项目名称前缀用于校验折行不产生横向滚动条-结尾标识A" : `长列表校验项目 ${String(i).padStart(2, "0")}`,
      }, 201)
    }
    await page.setViewportSize({ width: 1280, height: 430 })
    await page.goto("/board")
    const trigger = page.getByRole("combobox", { name: "项目筛选", exact: true })
    await trigger.click()
    const popup = page.locator('[data-slot="select-content"][data-open]')
    await popup.waitFor()
    const list = popup.locator('[role="listbox"]')
    await popup.evaluate((el) => Promise.all(el.getAnimations().map((anim) => anim.finished)))
    assert.equal((await popup.boundingBox())!.width, 384)
    const longLabel = list.getByText(/^超长项目名称前缀/).last()
    assert.ok(await longLabel.evaluate((el) =>
      el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis"))
    const overflow = await list.evaluate((el) => ({ scrollW: el.scrollWidth, clientW: el.clientWidth }))
    assert.ok(overflow.scrollW <= overflow.clientW, `select list overflow: ${overflow.scrollW} > ${overflow.clientW}`)

    const assertActiveVisible = async (step: string) => {
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      )
      const check = await popup.evaluate((root) => {
        const active = root.querySelector<HTMLElement>('[data-slot="select-item"][data-highlighted]')
        if (!active) return { ok: false, reason: "no highlighted item" }
        const item = active.getBoundingClientRect()
        const up = root.querySelector<HTMLElement>('[data-slot="select-scroll-up-button"]')
        const down = root.querySelector<HTMLElement>('[data-slot="select-scroll-down-button"]')
        const upRect = up && getComputedStyle(up).visibility !== "hidden" ? up.getBoundingClientRect() : null
        const downRect = down && getComputedStyle(down).visibility !== "hidden" ? down.getBoundingClientRect() : null
        const blockedTop = upRect ? item.top < upRect.bottom - 1 : false
        const blockedBottom = downRect ? item.bottom > downRect.top + 1 : false
        return { ok: !blockedTop && !blockedBottom, item, upRect, downRect }
      })
      assert.ok(check.ok, `${step}: ${JSON.stringify(check)}`)
    }

    for (let i = 0; i < 16; i++) await page.keyboard.press("ArrowDown")
    await assertActiveVisible("after ArrowDown x16")
    await page.keyboard.press("End")
    await assertActiveVisible("after End")
    await page.keyboard.press("Home")
    await assertActiveVisible("after Home")
    await page.keyboard.press("Escape")
    await popup.waitFor({ state: "hidden" })
    await page.setViewportSize({ width: 390, height: 800 })
    await page.getByRole("button", { name: "打开工作台导航" }).click()
    await trigger.waitFor()
    await page.getByRole("dialog", { name: "工作台导航" }).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const projectBox = (await trigger.boundingBox())!
    const focusBox = (await page.getByLabel("按需求聚焦", { exact: true }).boundingBox())!
    assert.ok(projectBox.width >= 120 && projectBox.x >= 0 && projectBox.x + projectBox.width <= 390)
    assert.ok(focusBox.y > projectBox.y + projectBox.height)
    assert.ok(focusBox.x >= 0 && focusBox.x + focusBox.width <= 390)
  })

  it("看板隐藏来源和所属需求，宽窄屏都能分别清除项目筛选和需求聚焦", async (t) => {
    const { page, req, make } = await workbench(t)
    const data = await req("GET", "/board?track=global&filter=all")
    const task = data.tasks.find((n: { title: string }) => n.title === "整理三种开场样例")
    const sibling = await make("task", "单独核对参考链接", task.projectId)
    const { origin, requirement } = data.lineage[task.id]
    const card = page.locator(`[data-slot=kanban-item][data-value="${task.id}"]`)
    const project = page.getByRole("combobox", { name: "项目筛选" })
    const focus = activeRequirement(page)
    const alert = page.getByText("正在聚焦：" + requirement.title)
    const dimmed = page.locator(`[data-value="${sibling.id}"] .task-card[data-dimmed]`)
    const otherProject = page.getByRole("button", { name: "准备周五复盘提纲", exact: true })
    await page.emulateMedia({ reducedMotion: "reduce" })
    for (const width of [1440, 390, 320]) {
      const nav = page.getByRole("dialog", { name: "工作台导航" })
      const openNav = async () => {
        if (width < 768) await page.getByRole("button", { name: "打开工作台导航" }).click()
        await project.waitFor()
      }
      const closeNav = async () => {
        if (width < 768) {
          await page.keyboard.press("Escape")
          await nav.waitFor({ state: "hidden" })
        }
      }
      await page.setViewportSize({ width, height: 800 })
      await page.goto("/board?project=" + task.projectId)
      assert.ok(await page.getByRole("button", { name: "清除筛选", exact: true }).isEnabled())
      assert.equal(await page.getByRole("combobox", { name: "按需求聚焦" }).count(), 0)
      await boardTools(page, "尺寸")
      await page.getByRole("button", { name: "标准", exact: true }).click()
      await card.scrollIntoViewIfNeeded()
      assert.equal(await card.getByText(origin.title, { exact: true }).count(), 0)
      assert.equal(await card.getByText(requirement.title, { exact: true }).count(), 0)
      assert.equal(await card.getByRole("button", { name: /所属需求/ }).count(), 0)
      await card.hover()
      assert.equal(await dimmed.count(), 0)
      await page.getByRole("button", { name: "宽览", exact: true }).click()
      const parent = card.locator(".lineage-chip").getByText(requirement.title, { exact: true })
      const source = card.locator(".lineage-chip").getByText(origin.title, { exact: true })
      await parent.scrollIntoViewIfNeeded()
      const top = (await source.boundingBox())!
      const bottom = (await parent.boundingBox())!
      assert.ok(top.y + top.height <= bottom.y)
      await parent.hover()
      await dimmed.waitFor()
      await parent.click()
      await alert.waitFor()
      await openNav()
      assert.equal(await shown(project), task.projectName)
      assert.equal(await shown(focus), requirement.title)
      await pick(page, "项目筛选", "全部项目")
      await project.and(page.locator(":focus")).waitFor()
      assert.equal(await shown(project), "全部项目")
      assert.equal(await shown(focus), requirement.title)
      await closeNav()
      await otherProject.waitFor()
      await dimmed.waitFor()
      assert.ok(await alert.isVisible())
      await openNav()
      await requirementRow(page, "全览").press("Space")
      await nav.waitFor({ state: "hidden" })
      await alert.waitFor({ state: "hidden" })
      assert.equal(await page.locator("[data-board-scroll] .task-card[data-dimmed]").count(), 0)
      await openNav()
      assert.equal(await shown(focus), "全览")
      await pick(page, "项目筛选", task.projectName)
      await requirementRow(page, requirement.title).click()
      await nav.waitFor({ state: "hidden" })
      await alert.waitFor()
      await openNav()
      await requirementRow(page, "全览").click()
      await nav.waitFor({ state: "hidden" })
      await alert.waitFor({ state: "hidden" })
      assert.equal(await otherProject.count(), 0)
      await openNav()
      assert.equal(await shown(project), task.projectName)
      assert.equal(await shown(focus), "全览")
      await project.press("Enter")
      await page.getByRole("option", { name: "全部项目" }).press("Enter")
      await page.getByRole("listbox").waitFor({ state: "hidden" })
      assert.equal(await shown(project), "全部项目")
      await closeNav()
      await otherProject.waitFor()
    }
  })

  it("解除派生线后按剩余子 Task 保持或清除需求聚焦，项目筛选不变", async (t) => {
    const { page, req, make } = await workbench(t)
    const project = await req("POST", "/projects", { name: "派生项目" }, 201)
    const parent = await make("requirement", "只看这个需求", project.id)
    for (const title of ["第一项", "第二项"])
      await req("POST", "/requirements/" + parent.id + "/tasks", { title }, 201)
    const canvas: Canvas = await req("GET", "/canvas?space=" + project.id)
    await req("PATCH", "/settings", { navDock: "left", navCollapsed: false })
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/canvas?project=" + project.id)
    const dock = page.getByRole("navigation", { name: "工作台导航" })
    const focus = activeRequirement(page)
    const back = page.getByRole("button", { name: "回菜品设计台", exact: true })
    const dimmed = page.locator("[data-board-scroll] .task-card[data-dimmed]")
    const unlink = async (id: string) => {
      await dock.getByRole("button", { name: "菜品设计台", exact: true }).click()
      await page.locator('[data-work-view="board"]').waitFor({ state: "detached" })
      const edge = page.getByTestId("rf__edge-" + id)
      await edge.press("Enter")
      await edge.locator(".kitchen-edge-flow").waitFor({ state: "attached" })
      const [response] = await Promise.all([page.waitForResponse("**/api/canvas/delete"), page.keyboard.press("Delete")])
      assert.deepEqual((await response.json()).edgeIds, [id])
      await edge.waitFor({ state: "detached" })
      await dock.getByRole("button", { name: "后厨看板", exact: true }).click()
      await page.locator("[data-board-scroll] .task-card").nth(1).waitFor()
      assert.equal(await shown(page.getByLabel("项目筛选", { exact: true })), project.name)
    }
    const gate = Promise.withResolvers<void>()
    await page.route("**/api/board?**", async (route) => {
      await gate.promise
      await route.continue()
    }, { times: 1 })
    await page.getByTestId("rf__node-" + canvas.edges[0].targetNodeId).getByRole("button", { name: "去后厨看板" }).click()
    await page.getByRole("status", { name: "正在载入后厨看板" }).waitFor()
    assert.equal(await back.count(), 0)
    gate.resolve()
    await page.getByText("2 个子 Task").waitFor()
    await unlink(canvas.edges[0].id)
    await page.getByText("1 个子 Task").waitFor()
    assert.equal(await shown(focus), parent.title)
    assert.equal(await dimmed.count(), 1)
    await back.click()
    await page.getByTestId("rf__node-" + parent.id).waitFor()
    assert.equal(new URL(page.url()).searchParams.get("project"), project.id)
    await dock.getByRole("button", { name: "后厨看板", exact: true }).click()
    await requirementRow(page, parent.title).click()
    await unlink(canvas.edges[1].id)
    await focus.filter({ hasText: "全览" }).waitFor()
    await back.waitFor({ state: "hidden" })
    assert.equal(await dimmed.count(), 0)
    assert.equal(new URL(page.url()).searchParams.get("project"), project.id)
  })

  it("看板空白只退出聚焦，卡片、菜单、弹层和拖动不退出，换项目时重置需求", async (t) => {
    const { page, req, make } = await workbench(t)
    const project = await req("POST", "/projects", { name: "每周食谱 · 菜品设计与食材采购" }, 201)
    const parent = await make("requirement", "本周需求", project.id)
    const task = await req("POST", "/requirements/" + parent.id + "/tasks", { title: "待核对" }, 201)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/board?project=" + project.id)
    const board = page.locator("[data-board-scroll]")
    const card = board.locator(`[data-value="${task.id}"] .task-card`)
    const focus = () => requirementRow(page, parent.title).click()
    const alert = page.getByText("正在聚焦：" + parent.title)
    const filter = page.getByRole("combobox", { name: "项目筛选" })
    const selection = activeRequirement(page)
    const inspector = page.getByRole("complementary", { name: "Task 详情" })
    await focus()
    await alert.waitFor()
    assert.ok(await filter.locator("[data-slot=select-value]").evaluate((el) =>
      el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis"))
    await card.getByRole("button", { name: "卡片属性 · 待核对" }).click()
    await page.getByRole("radio", { name: "天青" }).click()
    await page.keyboard.press("Escape")
    await page.getByRole("radio", { name: "天青" }).waitFor({ state: "hidden" })
    assert.ok(await alert.isVisible())
    await board.getByRole("button", { name: /泳道操作/ }).first().click()
    await page.getByRole("menuitem", { name: "编辑" }).click()
    const editLane = page.getByRole("dialog", { name: "编辑泳道列" })
    await editLane.waitFor()
    await page.keyboard.press("Escape")
    await editLane.waitFor({ state: "hidden" })
    assert.ok(await alert.isVisible())

    const handle = card.getByRole("button", { name: "待核对", exact: true })
    await handle.hover()
    await page.mouse.down()
    const lane = (await board.locator(".board-lane").first().boundingBox())!
    const gap = lane.x + lane.width + 8
    await page.mouse.move(gap, lane.y + 20, { steps: 8 })
    await page.locator(".task-card[inert]").waitFor()
    await page.mouse.up()
    await page.locator(".task-card[inert]").waitFor({ state: "hidden" })
    assert.ok(await alert.isVisible())
    await page.mouse.click(gap, lane.y + 20)
    await alert.waitFor({ state: "hidden" })
    assert.equal(await shown(filter), project.name)

    await focus()
    await alert.waitFor()
    await card.getByRole("button", { name: task.title, exact: true }).click()
    await inspector.waitFor()
    assert.ok(await alert.isVisible())
    await board.locator('section[data-project-key] .lane').filter({ hasNot: page.locator(".task-card") }).first().click()
    await alert.waitFor({ state: "hidden" })
    assert.ok(await inspector.isVisible())
    await page.keyboard.press("Escape")
    await inspector.waitFor({ state: "hidden" })
    assert.equal(await shown(filter), project.name)
    await focus()
    await alert.waitFor()
    const area = (await board.boundingBox())!
    await board.click({ position: { x: 40, y: area.height - 20 } })
    await alert.waitFor({ state: "hidden" })
    assert.equal(await shown(filter), project.name)

    for (const name of ["KOC 稿件质检", "无项目"]) {
      await focus()
      await alert.waitFor()
      await pick(page, "项目筛选", "全部项目")
      await alert.waitFor()
      assert.equal(await shown(selection), parent.title)
      await pick(page, "项目筛选", name)
      await alert.waitFor({ state: "hidden" })
      assert.equal(await shown(selection), "全览")
      await pick(page, "项目筛选", project.name)
    }
  })

  it("浅色和深色的原生与图层滚动条共用 6px 轨道和滑块颜色", async (t) => {
    const { page, req } = await workbench(t)
    await page.setViewportSize({ width: 1280, height: 650 })
    const colors: string[] = []
    for (const theme of ["light", "dark"]) {
      await req("PATCH", "/settings", { theme, navDock: "left", navCollapsed: false })
      await page.goto("/canvas")
      await page.waitForFunction((dark) => document.documentElement.classList.contains("dark") === dark, theme === "dark")
      const thumb = page.getByRole("navigation").locator('[data-slot="scroll-area-thumb"]')
      await thumb.waitFor()
      const styles = await thumb.evaluate((el) => {
        const nav = el.closest("nav")!
        return {
          width: el.getBoundingClientRect().width,
          color: getComputedStyle(el).backgroundColor,
          bg: getComputedStyle(nav).backgroundColor,
          nativeWidth: getComputedStyle(document.body, "::-webkit-scrollbar").width,
          nativeColor: getComputedStyle(document.body, "::-webkit-scrollbar-thumb").backgroundColor,
          track: getComputedStyle(document.body, "::-webkit-scrollbar-track").backgroundColor,
        }
      })
      const parseRgba = (css: string) => {
        const m = css.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 1]
        return [m[0] ?? 0, m[1] ?? 0, m[2] ?? 0, m[3] ?? 1] as const
      }
      const lum = (r: number, g: number, b: number) =>
        [r, g, b].map((v) => {
          const c = v / 255
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
        }).reduce((acc, c, i) => acc + c * [0.2126, 0.7152, 0.0722][i], 0)
      const [tr, tg, tb, ta] = parseRgba(styles.color)
      const [br, bg, bb] = parseRgba(styles.bg)
      const l1 = lum(tr * ta + br * (1 - ta), tg * ta + bg * (1 - ta), tb * ta + bb * (1 - ta))
      const l2 = lum(br, bg, bb)
      const contrast = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
      assert.equal(styles.width, 6)
      assert.equal(styles.nativeWidth, "6px")
      assert.equal(styles.track, "rgba(0, 0, 0, 0)")
      assert.equal(styles.color, styles.nativeColor)
      assert.ok(contrast >= 3, `${theme} contrast ${contrast.toFixed(2)} < 3`)
      colors.push(styles.color)
    }
    assert.notEqual(colors[0], colors[1])
  })

  it("小地图位于菜品设计台底部操作区，左右贴边和收起后都能切换，指南在新标签页打开", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "right", navCollapsed: false })
    await page.goto("/canvas")
    const footer = page.locator(".dock-footer")
    const map = footer.getByRole("button", { name: "小地图", exact: true })
    const guide = footer.getByRole("link", { name: "操作指南", exact: true })
    const more = footer.getByRole("button", { name: "更多", exact: true })
    await map.waitFor()
    assert.deepEqual((await footer.locator("button, a").allInnerTexts()).map((s) => s.trim()), ["小地图", "操作指南", "更多"])
    const toggleMap = async (on: boolean) => {
      await map.click()
      assert.equal(await map.getAttribute("aria-pressed"), String(on))
      assert.equal(await page.locator(".react-flow__minimap").isVisible(), on)
    }
    await toggleMap(true)
    await chooseDockItem(page, "停靠到左侧")
    await page.locator('nav[data-side="left"]').waitFor()
    await toggleMap(false)
    await page.getByRole("button", { name: "折叠浮栏" }).click()
    await page.locator('nav[data-collapsed="true"]').waitFor()
    await toggleMap(true)
    await page.keyboard.press("Tab")
    assert.ok(await guide.evaluate((el) => el === document.activeElement))
    const opened = page.waitForEvent("popup")
    await page.keyboard.press("Enter")
    const guidePage = await opened
    await guidePage.waitForURL("**/guide")
    await guidePage.getByRole("heading", { level: 1, name: "操作指南" }).waitFor()
    await guidePage.close()
    assert.equal(new URL(page.url()).pathname, "/canvas")
    assert.ok(await page.locator(".react-flow__minimap").isVisible())
    await page.getByRole("button", { name: "后厨看板", exact: true }).click()
    await page.locator(".task-card").first().waitFor()
    assert.equal(await map.count(), 0)
    assert.ok(await guide.isVisible())
    assert.ok(await more.isVisible())
  })

  it("折叠导航的更多菜单可用键盘切换主题，Esc 和关闭工作台设置后焦点回到更多", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "right", navCollapsed: true, theme: "system" })
    await page.emulateMedia({ colorScheme: "light" })
    await page.goto("/board")
    const more = page.getByRole("navigation").getByRole("button", { name: "更多", exact: true })
    const menu = page.getByRole("menu")
    await more.press("ArrowDown")
    await menu.waitFor()
    assert.equal(await more.getAttribute("aria-expanded"), "true")
    const themes = menu.getByRole("menuitemradio")
    assert.deepEqual(await themes.allInnerTexts(), ["跟随系统", "浅色", "深色"])
    assert.ok(await menu.getByRole("menuitemradio", { name: "跟随系统" }).isChecked())
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("ArrowDown")
    const dark = menu.getByRole("menuitemradio", { name: "深色" })
    assert.ok(await dark.evaluate((el) => el === document.activeElement))
    await page.keyboard.press("Enter")
    await page.locator("html.dark").waitFor({ state: "attached" })
    assert.ok(await dark.isChecked())
    assert.equal((await req("GET", "/settings")).theme, "dark")
    await page.keyboard.press("Escape")
    await menu.waitFor({ state: "hidden" })
    await more.and(page.locator(":focus")).waitFor()
    await page.keyboard.press("Enter")
    await menu.waitFor()
    await page.keyboard.press("End")
    const settings = menu.getByRole("menuitem", { name: "工作台设置" })
    await settings.and(page.locator(":focus")).waitFor()
    await page.keyboard.press("Enter")
    const dialog = page.getByRole("dialog", { name: "工作台设置" })
    await dialog.waitFor()
    await menu.waitFor({ state: "hidden" })
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    await more.and(page.locator(":focus")).waitFor()
  })

  it("关键按钮下压收起底影，工具按钮保持轻量，减少动态效果时工具栏与场景静止", async (t) => {
    const { page } = await workbench(t)
    await page.goto("/canvas")
    const tray = page.locator(".creation-tray")
    const key = tray.getByRole("button", { name: "议题", exact: true })
    await key.hover()
    assert.equal(await tray.locator(".remy-key-btn").count(), 1)
    await page.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector(".creation-tray")!).transform).f === -2)
    await page.mouse.down()
    await page.waitForFunction(() => {
      const button = document.querySelector(".creation-tray .remy-key-btn")!
      return new DOMMatrix(getComputedStyle(button).transform).f === 2 && getComputedStyle(button, "::after").opacity === "0"
    })
    await page.mouse.move(4, 4)
    await page.mouse.up()
    await page.emulateMedia({ reducedMotion: "reduce" })
    await key.hover()
    assert.equal(await key.evaluate(el => getComputedStyle(el).transform), "none")
    assert.equal(await tray.evaluate(el => getComputedStyle(el).transform), "none")
    const table = page.locator(".tabletop")
    await table.hover()
    assert.equal(await table.locator("svg").evaluate(el => getComputedStyle(el).transform), "none")
    assert.equal(await table.evaluate((el) => el.getAnimations({ subtree: true }).length), 0)
  })

  it("两款顶栏按容器宽度缩放，分层悬浮时不挤压标题、统计和操作区", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left", navCollapsed: false })
    const header = page.locator(".pipeline-header")
    const slot = header.locator(".header-scene-slot")
    const geometry = () => header.evaluate((el) => {
      const title = el.querySelector("h1")!
      const stats = el.querySelector('[aria-label="工作台统计"]')!
      return {
        reserved: el.closest("main")!.style.getPropertyValue("--header-h"),
        slot: el.querySelector(".header-scene-slot")!.getBoundingClientRect().toJSON(),
        title: title.getBoundingClientRect().toJSON(),
        scope: title.parentElement!.getBoundingClientRect().left,
        stats: stats.getBoundingClientRect().toJSON(),
        overflow: stats.scrollWidth - stats.clientWidth,
      }
    })
    for (const [route, art] of [["board", "kitchen"], ["canvas", "tabletop"]]) {
      await page.goto("/" + route)
      const scene = header.locator("." + art)
      await scene.waitFor({ state: "attached" })
      for (const [width, size, reserved] of [
        [1600, 200, 117], [1100, 156, 95], [905, 112, 80],
        [790, 92, 80], [390, 64, 80], [320, 0, 80],
      ]) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForFunction(([w, reserved]) => {
          const slot = document.querySelector(".header-scene-slot")!
          return slot.getBoundingClientRect().width === w &&
            slot.closest(".header-position")!.getAnimations().length === 0 &&
            slot.closest("main")!.style.getPropertyValue("--header-h") === reserved + "px"
        }, [size, reserved])
        const before = await geometry()
        assert.equal(before.slot.height, size / 2)
        assert.ok(before.slot.right <= before.scope)
        assert.ok(before.title.right <= before.stats.left)
        assert.equal(before.overflow, 0)
        if (size) {
          await slot.locator('[data-scene-playing="true"]').waitFor()
          await page.mouse.move(2, 2)
          const drawing = scene.locator("svg")
          await page.waitForFunction(() => getComputedStyle(document.querySelector(".header-art svg")!).transform === "none")
          assert.deepEqual(await drawing.boundingBox(), await slot.boundingBox())
          await scene.hover()
          await page.waitForFunction(() => {
            const svg = document.querySelector(".header-art svg")!
            return new DOMMatrix(getComputedStyle(svg).transform).a === 1.05 &&
              new DOMMatrix(getComputedStyle(svg.querySelector(".front")!).transform).f === -5
          })
          assert.deepEqual(await geometry(), before)
          const lifted = (await drawing.boundingBox())!
          assert.ok(lifted.x + lifted.width <= before.scope && lifted.y + lifted.height < reserved)
          const lifts = await drawing.locator(".scene-depth").evaluateAll((layers) =>
            layers.map((layer) => new DOMMatrix(getComputedStyle(layer).transform).f))
          assert.deepEqual(lifts, [-1, -3, -5])
        } else {
          await slot.locator('[data-scene-playing="false"]').waitFor({ state: "attached" })
        }
        for (const button of await header.getByRole("button").all()) {
          const box = (await button.boundingBox())!
          await button.click({ position: { x: box.width / 2, y: 1 }, trial: true })
        }
        await page.mouse.move(2, 2)
      }
    }
  })

  it("顶栏遇到长项目名和三位数统计时先缩插画，窄屏仍可直接点到三个数字", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "华东运营团队 · 每周内容与用户反馈整理" }, 201)
    await req("PATCH", "/settings", { navDock: "right", navCollapsed: false })
    await page.addInitScript((id) => localStorage.setItem("remy.space", id), project.id)
    const pipeline = await req("GET", "/pipeline?space=" + project.id)
    pipeline.topics.open = pipeline.requirements.open = pipeline.tasks.active = pipeline.tasks.total = 999
    await page.route("**/api/pipeline?*", (route) => route.fulfill({ json: pipeline }))
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.setViewportSize({ width: 832, height: 820 })
    await page.goto("/canvas")
    const header = page.locator(".pipeline-header")
    await header.getByRole("button", { name: "任务 999" }).waitFor()
    await header.getByText(project.name).waitFor()
    await page.evaluate(() => document.fonts.ready)
    for (const width of [832, 390, 320]) {
      await page.setViewportSize({ width, height: 820 })
      if (width < 768) await page.getByRole("button", { name: "打开工作台导航" }).waitFor()
      const drawing = await header.locator(".header-scene-slot").boundingBox()
      if (width === 320) assert.equal(drawing, null)
      else assert.ok(drawing && drawing.width > 0 && drawing.width < (width === 832 ? 112 : 64))
      const hits = await header.getByRole("button").evaluateAll((buttons) => buttons.map((button) => {
        const rect = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(rect.right - 2, rect.y + rect.height / 2))
      }))
      assert.deepEqual(hits, [true, true, true])
      assert.ok(await header.locator(".pipeline-stats").evaluate((el) => el.scrollWidth <= el.clientWidth))
    }
  })

  it("顶栏切换沿用键盘入口，书写与煮汤场景离屏时暂停，开启减动效时显示静帧", async (t) => {
    const { page } = await workbench(t)
    await page.goto("/canvas")
    const header = page.locator(".pipeline-header")
    for (const [name, layer] of [["tabletop", "recipe-write"], ["kitchen", "spoon-lift"]]) {
      const story = header.locator("." + name)
      const action = story.locator("g." + layer)
      await header.locator("." + name + '[data-scene-playing="true"]').waitFor()
      assert.equal(await action.evaluate((el) => getComputedStyle(el).animationName), layer)
      const away = await page.addStyleTag({ content: ".header-position { transform: translateY(-200vh) }" })
      await header.locator('[data-scene-playing="false"]').waitFor()
      assert.equal(await action.evaluate((el) => getComputedStyle(el).animationPlayState), "paused")
      // The pointer can still be leaving the scene. Check the loops independently of the hover transition.
      assert.ok(await story.evaluate((el) => el.getAnimations({ subtree: true })
        .filter((animation) => animation instanceof CSSAnimation)
        .every((animation) => animation.playState === "paused")))
      await away.evaluate((el) => el.remove())
      await header.locator('[data-scene-playing="true"]').waitFor()
      assert.equal(await action.evaluate((el) => getComputedStyle(el).animationPlayState), "running")
      await page.emulateMedia({ reducedMotion: "reduce" })
      await header.locator('[data-scene-static="true"]').waitFor()
      await story.hover()
      assert.equal(await story.evaluate((el) => el.getAnimations({ subtree: true }).length), 0)
      const focalPoint = story.locator(name === "tabletop" ? ".recipe-ink" : 'image[data-layer="stew"]')
      assert.ok(await focalPoint.evaluate((el) => el.checkVisibility({ checkOpacity: true })))
      assert.equal(await action.evaluate((el) => getComputedStyle(el).transform), "none")
      await page.emulateMedia({ reducedMotion: "no-preference" })
      await header.getByRole("button", { name: name === "tabletop" ? /^任务 / : /^议题 / }).press("Enter")
    }
    await header.locator(".tabletop g.recipe-write").waitFor()
  })

  it("后厨顶栏的气泡升起后破开，勺面随抬柄闪光，锅和餐布始终落在原处", async (t) => {
    const { page } = await workbench(t)
    await page.goto("/board")
    const scene = page.locator('.kitchen[data-scene-playing="true"]')
    const frames = await scene.evaluate((el) => {
      const animations = el.getAnimations({ subtree: true })
      for (const animation of animations) animation.pause()
      const handle = el.querySelector(".spoon-lift circle")!
      const bubble = el.querySelector(".broth-bubble")!
      return [0, 760, 1520, 1840, 3240, 4080].map((time) => {
        for (const animation of animations) animation.currentTime = time
        return {
          layers: [...el.querySelectorAll("image")].map((item) => item.getBoundingClientRect().toJSON()),
          handle: handle.getBoundingClientRect().y,
          glint: getComputedStyle(el.querySelector(".spoon-glint")!).opacity,
          bubble: bubble.getBoundingClientRect().y,
          pop: getComputedStyle(el.querySelector(".broth-pop")!).opacity,
        }
      })
    })
    const [rest, start, rise, pop, lift, settle] = frames
    for (const frame of frames) assert.deepEqual(frame.layers, rest.layers)
    assert.ok(start.bubble > rise.bubble)
    assert.deepEqual([rise.pop, pop.pop], ["0", "1"])
    assert.ok(rest.handle - lift.handle > 2 && rest.handle - lift.handle < 6)
    assert.equal(settle.handle, rest.handle)
    assert.deepEqual([rest.glint, lift.glint, settle.glint], ["0", "1", "0"])
  })

  it("双业务面板随桌面宽度避让顶栏，拉宽后回到顶线", async (t) => {
    const { page } = await workbench(t)
    await page.goto("/board")
    await page.getByRole("button", { name: "整理三种开场样例", exact: true }).click()
    await page.getByRole("complementary", { name: "Task 详情" }).waitFor()
    await page.keyboard.press("Control+j")
    await page.getByRole("complementary", { name: "草稿簿" }).waitFor()
    for (const width of [800, 1600, 1800]) {
      await page.setViewportSize({ width, height: 900 })
      await page.waitForFunction((crowded) => {
        const left = document
          .querySelector('aside[aria-label="草稿簿"]')
          ?.getBoundingClientRect()
        const right = document.querySelector("aside.inspector")?.getBoundingClientRect()
        const y = crowded
          ? Math.ceil(Math.max(...[...document.querySelectorAll(".pipeline-header, .header-scene-slot")].map((el) => el.getBoundingClientRect().bottom))) + 12
          : 12
        return left && right && left.top === y && right.top === y && left.right <= right.left
      }, width < 1800)
    }
  })

  it("六色泳道与十四色卡片在两种主题下显示，快捷改色和详情改色共享保存结果", async (t) => {
    const { page, req, make } = await workbench(t)
    await req(
      "POST",
      "/board/columns",
      { scope: "global", name: "玫瑰列", colorToken: "destructive" },
      201,
    )
    const task = await make("task", "调色测试")
    await page.goto("/board")
    const item = page.locator(`[data-slot=kanban-item][data-value="${task.id}"]`)
    const card = item.locator(".task-card")
    const colors = ["岩雾", "薰衣草", "海蓝", "天青", "松石", "薄荷", "青柠", "柠黄", "琥珀", "蜜橘", "摩卡", "玫瑰", "樱粉", "梅紫"]
    for (const dark of [false, true]) {
      await page.emulateMedia({ colorScheme: dark ? "dark" : "light" })
      await page.waitForFunction(
        (v) => document.documentElement.classList.contains("dark") === v,
        dark,
      )
      await card.waitFor()
      const lanes = await page
        .locator("[data-board-header] [data-slot=kanban-column]")
        .evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor))
      assert.equal(new Set(lanes).size, 6)
      assert.ok(lanes.every((c) => c !== "rgba(0, 0, 0, 0)"))
      await page.mouse.move(8, 8)
      await page.locator('[data-slot="hover-card-portal"]').waitFor({ state: "hidden" }).catch(() => {})
      const properties = item.getByRole("button", { name: "卡片属性 · 调色测试" })
      await properties.hover()
      await properties.click()
      const picker = page.locator('[data-slot="popover-content"]')
      const paint = () => card.evaluate((el) => {
        const style = getComputedStyle(el)
        const end = style.getPropertyValue("--signal-end")
        const ctx = document.createElement("canvas").getContext("2d")!
        ctx.fillStyle = end || style.backgroundColor
        ctx.fillRect(0, 0, 1, 1)
        return {
          bg: end || style.backgroundColor,
          gradient: style.backgroundImage,
          rgb: Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)),
        }
      })
      const surfaces = new Set<string>()
      const pills = new Set<string>()
      for (const name of colors) {
        const radio = picker.getByRole("radio", { name, exact: true })
        await radio.click()
        await page.waitForFunction(
          (label) =>
            document.querySelector<HTMLInputElement>(
              `[data-slot=popover-content] input[aria-label="${label}"]`,
            )?.checked,
          name,
        )
        const { bg, gradient, rgb: [red, green, blue] } = await paint()
        assert.match(gradient, /linear-gradient/)
        if (!dark && name === "薄荷") assert.ok(green > blue && green > red)
        if (!dark && name === "天青") assert.ok(blue > green && blue > red)
        surfaces.add(bg)
        await card.getByText("卡片标记色 · " + name, { exact: true }).waitFor({ state: "attached" })
        pills.add(await card.locator("[data-urgency]").evaluate((el) => getComputedStyle(el).backgroundColor))
      }
      assert.equal(surfaces.size, 14)
      assert.equal(pills.size, 1)
      await page.keyboard.press("Escape")
      await picker.waitFor({ state: "hidden" })
      await item.getByRole("button", { name: "调色测试", exact: true }).click()
      const inspector = page.getByRole("complementary", { name: "Task 详情" })
      await inspector.getByRole("button", { name: "属性" }).click()
      const selected = page.getByRole("radio", { name: "梅紫" })
      assert.equal(await selected.isChecked(), true)
      const response = page.waitForResponse(
        (r) => r.url().endsWith("/nodes/" + task.id) && r.request().method() === "PATCH",
      )
      await page.getByRole("radio", { name: "跟随项目（默认）" }).click()
      assert.equal((await (await response).json()).cardColor, null)
      await page.keyboard.press("Escape")
      await page.getByRole("radio", { name: "跟随项目（默认）" }).waitFor({ state: "hidden" })
      await page.keyboard.press("Escape")
      await inspector.waitFor({ state: "hidden" })
      const resetTone = await card.evaluate((el) => getComputedStyle(el).getPropertyValue("--tone").trim())
      const projectTone = await card.evaluate((el) => getComputedStyle(el).getPropertyValue("--project-tone").trim())
      assert.equal(resetTone, projectTone)
    }
  })

  it("任务属性可冻结、解冻和取消归档，确认归档后只关闭对应详情并支持撤销", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "卡片操作" }, 201)
    const task = await req("POST", "/nodes", {
      projectId: project.id, nodeKind: "task", title: "检查流转", x: 380, y: 180,
    }, 201)
    const other = await req("POST", "/nodes", {
      projectId: project.id, nodeKind: "task", title: "保留详情", x: 380, y: 450,
    }, 201)
    const writes: string[] = []
    page.on("request", (request) => {
      if (request.method() !== "GET") writes.push(request.method() + " " + new URL(request.url()).pathname)
    })
    const properties = page.getByRole("button", { name: "卡片属性 · " + task.title })
    const panel = page.getByRole("dialog", { name: "卡片属性" })
    const confirm = page.getByRole("alertdialog", { name: "归档此节点？" })
    await openCanvasAtActualSize(page, project.id)
    await properties.press("Enter")
    await panel.getByRole("button", { name: "冻结" }).press("Enter")
    const frozen = page.locator(".flow-tile[data-frozen]")
    await frozen.waitFor()
    await frozen.locator("[data-slot=badge]").filter({ hasText: "已冻结" }).waitFor()
    assert.equal(await page.locator(".react-flow__node.selected").count(), 0)
    assert.equal(await page.locator(".canvas-inspector").count(), 0)
    await panel.getByRole("button", { name: "解冻" }).click()
    await page.locator(".flow-tile[data-frozen]").waitFor({ state: "hidden" })
    await panel.getByRole("button", { name: "归档" }).click()
    await confirm.getByRole("button", { name: "取消" }).click()
    await confirm.waitFor({ state: "hidden" })
    await panel.getByRole("button", { name: "归档" }).and(page.locator(":focus")).waitFor()
    await page.keyboard.press("Escape")
    await properties.and(page.locator(":focus")).waitFor()
    assert.deepEqual(writes, ["POST /api/evolution/freeze", "POST /api/evolution/unfreeze"])
    await page.goto("/board?project=" + project.id)
    const inspector = page.getByRole("complementary", { name: "Task 详情" })
    for (const open of [other, task]) {
      await page.getByRole("button", { name: open.title, exact: true }).click()
      const title = inspector.getByRole("textbox", { name: "标题", exact: true })
      assert.equal(await title.inputValue(), open.title)
      if (open === other) await properties.click()
      else await inspector.getByRole("button", { name: "属性", exact: true }).click()
      const controls = open === other ? panel : page.locator(".detail-subpanel[data-open]")
      const archive = controls.getByRole("button", { name: "归档" })
      await archive.click()
      if (open === task) {
        await confirm.getByRole("button", { name: "取消" }).and(page.locator(":focus")).waitFor()
        await page.keyboard.press("Escape")
        await archive.and(page.locator(":focus")).waitFor()
        await archive.click()
      }
      await confirm.getByRole("button", { name: "归档" }).click()
      await properties.waitFor({ state: "detached" })
      if (open === other) assert.equal(await title.inputValue(), other.title)
      else await inspector.waitFor({ state: "hidden" })
      assert.equal(writes.at(-1), "DELETE /api/nodes/" + task.id)
      await page.keyboard.press("Control+z")
      await properties.waitFor()
      await inspector.waitFor({ state: "detached" })
      assert.equal(writes.at(-1), "POST /api/history/undo")
    }
  })

  it("完成卡保留自选底色，聚焦其他需求时只应用一次淡化", async (t) => {
    const { page, req, make } = await workbench(t)
    const parent = await make("requirement", "另一组")
    await req("POST", "/requirements/" + parent.id + "/tasks", { title: "未完成子项" }, 201)
    let done = await req(
      "POST",
      "/nodes",
      { title: "已完成的调色任务", nodeKind: "task", cardColor: "success" },
      201,
    )
    for (const stage of [
      "plan",
      "review_plan",
      "coding",
      "review",
      "testing",
      "human_accept",
      "completed",
    ]) {
      done = await req("POST", "/streams/" + done.streamId + "/stage", {
        expectedStageRevision: done.stageRevision,
        action: stage === "completed" ? "accept" : "advance",
        toStage: stage,
      })
    }
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/board")
    const card = page.locator(`[data-value="${done.id}"] .task-card`)
    await card.scrollIntoViewIfNeeded()
    await card.getByRole("button", { name: /卡片属性/ }).click()
    assert.ok(await page.getByRole("dialog", { name: "卡片属性" }).getByRole("button", { name: "冻结" }).isDisabled())
    await page.keyboard.press("Escape")
    assert.equal(await card.locator(".stage-art, .stage-scene, .completion-star").count(), 0)
    assert.equal(await card.locator("[data-card-color=success]").count(), 1)
    for (const dark of [false, true]) {
      await page.emulateMedia({ colorScheme: dark ? "dark" : "light" })
      await page.waitForFunction(
        (v) => document.documentElement.classList.contains("dark") === v,
        dark,
      )
      await card.waitFor()
      const paint = await card.evaluate((el) => {
        const s = getComputedStyle(el)
        const ctx = document.createElement("canvas").getContext("2d")!
        ctx.fillStyle = s.backgroundColor
        ctx.fillRect(0, 0, 1, 1)
        return {
          bg: Array.from(ctx.getImageData(0, 0, 1, 1).data),
          opacity: getComputedStyle(el).opacity,
          edge: s.borderColor,
          laneEdge: getComputedStyle(el.closest("[data-slot=kanban-column]")!).borderColor,
          decoration: getComputedStyle(el.querySelector(".task-title")!).textDecorationLine,
        }
      })
      assert.ok(await card.evaluate((el) => getComputedStyle(el).getPropertyValue("--signal-surface").includes("color-mix")))
      assert.equal(paint.opacity, "0.85")
      assert.equal(paint.decoration, "line-through")
      await requirementRow(page, "另一组").click()
      await page.waitForFunction((id) => {
        const card = document.querySelector(`[data-value="${id}"] .task-card`)
        return (
          card &&
          getComputedStyle(card).opacity === "0.4" &&
          getComputedStyle(card.parentElement!).opacity === "1"
        )
      }, done.id)
      await page.getByRole("button", { name: "退出聚焦" }).click()
      await page.waitForFunction(
        (id) =>
          getComputedStyle(document.querySelector(`[data-value="${id}"] .task-card`)!).opacity ===
          "0.85",
        done.id,
      )
    }
  })

  it("连续请求表单逐个出现，退出时保留文字且第二次提交只创建一个 Task", async (t) => {
    const { page, req } = await workbench(t)
    await page.goto("/board")
    const trigger = page.getByRole("button", { name: "新建 Task", exact: true })
    await trigger.evaluate((el) => {
      el.click()
      el.click()
    })
    const dialog = page.getByRole("dialog", { name: "新建 Task" })
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    assert.equal((await dialog.getByRole("combobox", { name: "所属项目" }).boundingBox())!.height, 36)
    const first = await dialog.elementHandle()
    assert.ok(first)
    await page.keyboard.press("Escape")
    await page.waitForFunction((el) => !el.isConnected, first)
    await dialog.getByRole("textbox").fill("队列中的任务")
    await dialog.getByRole("button", { name: "创建 Task" }).click()
    await page.getByRole("complementary", { name: "Task 详情" }).waitFor()
    assert.equal(
      (await req("GET", "/board?track=global&filter=all")).tasks.filter(
        (n: { title: string }) => n.title === "队列中的任务",
      ).length,
      1,
    )
  })

  it("嵌套确认初始聚焦取消，Esc 退场保留内容、归还焦点并遵循减少动态效果", async (t) => {
    const { page } = await workbench(t)
    await page.goto("/board")
    const prefs = page.getByRole("dialog", { name: "工作台设置" })
    for (const reduced of [false, true]) {
      await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" })
      await chooseDockItem(page, "工作台设置")
      const trigger = prefs.getByRole("button", { name: "清空示例" })
      await trigger.click()
      const alert = page.getByRole("alertdialog")
      await alert.waitFor()
      await page.waitForFunction(() => document.activeElement?.textContent === "取消")
      await page.keyboard.press("Control+j")
      assert.equal(await page.locator('aside[aria-label="草稿簿"]').count(), 0)
      const exit = await alert.evaluate(async (el) => {
        // Record styles at the actual close commit, before automation round trips.
        return await new Promise<{
          popup: string
          backdrop: string
          delay: string
          blur: string
          title: string
          elapsed: number
        }>((resolve) => {
          const obs = new MutationObserver(() => {
            if (!el.hasAttribute("data-closed")) return
            obs.disconnect()
            const bg = document.querySelector('[data-slot="alert-dialog-overlay"]')!
            const start = performance.now()
            const styles = {
              popup: getComputedStyle(el).animationDuration,
              backdrop: getComputedStyle(bg).animationDuration,
              delay: getComputedStyle(bg).animationDelay,
              blur: getComputedStyle(bg).backdropFilter,
              title: el.textContent ?? "",
            }
            const end = new MutationObserver(() => {
              if (!el.isConnected) {
                end.disconnect()
                resolve({ ...styles, elapsed: performance.now() - start })
              }
            })
            end.observe(document.body, { childList: true, subtree: true })
          })
          obs.observe(el, { attributes: true })
          el.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
          )
        })
      })
      assert.equal(exit.popup, reduced ? "0.1s" : "0.2s")
      assert.equal(exit.backdrop, reduced ? "0.1s" : "0.2s")
      assert.equal(exit.delay, "0s")
      assert.equal(exit.blur, reduced ? "none" : "blur(4px)")
      assert.match(exit.title, /清空示例/)
      assert.ok(exit.elapsed >= (reduced ? 80 : 170), String(exit.elapsed))
      assert.equal(await trigger.evaluate((el) => el === document.activeElement), true)
      await page.keyboard.press("Escape")
      await prefs.waitFor({ state: "hidden" })
    }
  })

  it("工作台设置从读取到就绪、切换主题时保持原位", async (t) => {
    const { page } = await workbench(t)
    const ready = Promise.withResolvers<void>()
    await page.route("**/api/seed/preview", async (route) => {
      await ready.promise
      await route.continue()
    })
    await page.goto("/board")
    await chooseDockItem(page, "工作台设置")
    const dialog = page.getByRole("dialog", { name: "工作台设置" })
    await dialog.getByRole("status", { name: "正在读取示例计数" }).waitFor()
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const initial = await dialog.boundingBox()
    ready.resolve()
    await dialog.getByRole("button", { name: "重载示例" }).waitFor()
    assert.deepEqual(await dialog.boundingBox(), initial)
    await dialog.getByLabel("深色", { exact: true }).click()
    await page.locator("html.dark").waitFor({ state: "attached" })
    assert.deepEqual(await dialog.boundingBox(), initial)
  })

  it("图层与画布双向选择，框标题就地提交，手机点选后收起导航", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left", navCollapsed: false })
    const project = (await req("GET", "/projects"))[0]
    const data: Canvas = await req("GET", "/canvas?space=" + project.id)
    const frame = data.frames.find((f) => f.title === "选题与提案")!
    const child = data.nodes.find((n) => n.canvasFrameId === frame.id)!
    await page.goto("/canvas")
    const layers = page.getByRole("region", { name: "图层" })
    const row = layers.getByRole("button", { name: child.title, exact: true })
    const arrow = layers.getByRole("button", { name: "折叠" + frame.title, exact: true })
    const item = (id: string) => page.getByTestId("rf__node-" + id)
    await row.click()
    await page.locator('.react-flow__node.selected[data-id="' + child.id + '"]').waitFor()
    assert.equal(await row.getAttribute("aria-current"), "location")
    await arrow.click()
    assert.equal(await row.isVisible(), false)
    assert.equal(await item(child.id).evaluate((el) => el.classList.contains("selected")), true)
    await layers.getByRole("button", { name: "展开" + frame.title, exact: true }).click()

    const frameRow = layers.locator(".layer-row").filter({ hasText: frame.title })
    await frameRow.click()
    const title = page.getByRole("textbox", { name: "矩形框标题" })
    await title.waitFor()
    await item(frame.id).locator(".frame-handle").dblclick()
    assert.deepEqual(await title.evaluate((el: HTMLInputElement) => [
      document.activeElement === el, el.selectionStart, el.selectionEnd,
    ]), [true, 0, frame.title.length])
    const updates: object[] = []
    page.on("request", (r) => {
      if (r.method() === "PATCH" && r.url().endsWith("/frames/" + frame.id)) updates.push(r.postDataJSON())
    })
    await title.fill("取消的名称")
    await title.dispatchEvent("keydown", { key: "Enter", isComposing: true })
    assert.deepEqual(updates, [])
    await title.press("Escape")
    assert.equal(await title.inputValue(), frame.title)
    await title.fill(" 新框名 ")
    const saved = page.waitForResponse((r) => r.url().endsWith("/frames/" + frame.id) && r.ok())
    await title.press("Enter")
    await saved
    await layers.locator(".layer-row").filter({ hasText: "新框名" }).waitFor()
    assert.deepEqual(updates, [{ title: "新框名" }])
    const tray = page.getByRole("group", { name: "画布选择操作" })
    await tray.getByRole("button", { name: "反转" }).click()
    await page.waitForFunction(() => document.querySelector('[data-slot="toggle-group-item"][data-pressed]')?.textContent === "反转")
    assert.deepEqual(updates, [{ title: "新框名" }, { styleVariant: "inverse" }])

    await page.setViewportSize({ width: 390, height: 740 })
    await page.getByRole("button", { name: "打开工作台导航" }).click()
    const nav = page.getByRole("dialog", { name: "工作台导航" })
    await nav.getByRole("button", { name: "折叠新框名" }).click()
    await nav.getByRole("button", { name: "展开新框名" }).click()
    await nav.getByRole("button", { name: child.title, exact: true }).click()
    await nav.waitFor({ state: "hidden" })
    assert.equal(await item(child.id).evaluate((el) => el.classList.contains("selected")), true)
    const archive = tray.getByRole("button", { name: "归档", exact: true })
    await archive.scrollIntoViewIfNeeded()
    assert.equal(await tray.evaluate((el) => el.scrollWidth > el.clientWidth && el.scrollLeft > 0), true)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    const openNav = page.getByRole("button", { name: "打开工作台导航" })
    await openNav.click()
    await nav.getByRole("button", { name: "后厨看板", exact: true }).click()
    await page.getByRole("heading", { name: "后厨看板" }).waitFor()
    await openNav.click()
    const requirements = nav.locator(".layer-scroll").getByRole("button")
    const requirement = requirements.nth(1)
    await requirement.click()
    await nav.waitFor({ state: "hidden" })
    await openNav.click()
    assert.equal(await requirement.getAttribute("aria-current"), "location")
    await requirements.first().click()
    await nav.waitFor({ state: "hidden" })
  })

  it("定位等待可用宽度时，新的键盘选择会取消旧定位", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left", navCollapsed: false })
    const project = (await req("GET", "/projects"))[0]
    const data: Canvas = await req("GET", "/canvas?space=" + project.id)
    const [first, second] = data.nodes
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/canvas")
    const layers = page.getByRole("region", { name: "图层" })
    const viewport = page.locator(".react-flow__viewport")
    await page.getByTestId("rf__node-" + first.id).waitFor()
    const sizeLimit = await page.addStyleTag({ content: ".react-flow { width: 150px !important; }" })
    await page.waitForFunction(() => document.querySelector(".react-flow")?.clientWidth === 150)
    await layers.getByRole("button", { name: first.title, exact: true }).click()
    await page.locator('.react-flow__node.selected[data-id="' + first.id + '"]').waitFor()
    const other = page.getByTestId("rf__node-" + second.id)
    await other.press("Enter")
    await page.locator('.react-flow__node.selected[data-id="' + second.id + '"]').waitFor()
    assert.equal(await layers.getByRole("button", { name: second.title, exact: true }).getAttribute("aria-current"), "location")
    const before = await viewport.evaluate((el) => el.style.transform)
    await sizeLimit.evaluate((el) => el.remove())
    await page.waitForFunction(() => document.querySelector(".react-flow")!.clientWidth > 500)
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    assert.equal(await viewport.evaluate((el) => el.style.transform), before)
  })

  it("图层目标等待测量后自动聚焦，只把目标卡放入镜头", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "延迟测量" }, 201)
    for (const [title, x] of [["左端", 0], ["右端目标", 4800]] as const)
      await req("POST", "/nodes", { nodeKind: "note", title, projectId: project.id, x, y: 100 }, 201)
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: .5 }))
      const style = document.createElement("style")
      style.id = "waiting-for-measurement"
      style.textContent = ".react-flow__node-tile { display: none !important }"
      document.addEventListener("DOMContentLoaded", () => document.head.append(style), { once: true })
    }, project.id)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/canvas")
    const layers = page.getByRole("region", { name: "图层" })
    await layers.getByRole("button", { name: "右端目标", exact: true }).click()
    const target = page.locator(".react-flow__node.selected").filter({ hasText: "右端目标" })
    await target.waitFor({ state: "attached" })
    assert.equal(await target.isVisible(), false)
    await page.locator("#waiting-for-measurement").evaluate((el) => el.remove())
    await page.waitForFunction(() => {
      const el = document.querySelector(".react-flow__viewport")!
      const rect = el.querySelector(".react-flow__node.selected")!.getBoundingClientRect()
      return new DOMMatrix(getComputedStyle(el).transform).a > 1
        && rect.left > 0 && rect.right < innerWidth && rect.top > 0 && rect.bottom < innerHeight
    })
    assert.ok((await page.locator(".react-flow__node-tile").filter({ hasText: "左端" }).boundingBox())!.x < 0)
  })

  it("点空分类后新建第一张议题，镜头保持在原位", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "空分类" }, 201)
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 23, y: 70, zoom: .6 }))
    }, project.id)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/canvas")
    await page.getByText("菜品设计台还是空的").waitFor()
    const viewport = page.locator(".react-flow__viewport")
    const before = await viewport.evaluate((el) => el.style.transform)
    await page.getByRole("button", { name: "议题 0", exact: true }).click()
    await page.getByRole("button", { name: "新建议题", exact: true }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByRole("textbox").fill("第一张议题")
    await dialog.getByRole("button", { name: "创建" }).click()
    await page.locator(".react-flow__node-tile").filter({ hasText: "第一张议题" }).waitFor()
    await page.locator(".canvas-inspector").waitFor()
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    assert.equal(await viewport.evaluate((el) => el.style.transform), before)
  })

  it("框成员冻结刷新期间不能重复提交，解冻失败后可以重试", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left", navCollapsed: false })
    const frame = await req("POST", "/frames", { title: "待冻结的框", x: 0, y: 0, width: 540, height: 350 }, 201)
    const members = await Promise.all(["里面甲", "里面乙"].map((title) => req("POST", "/nodes", { nodeKind: "idea", title }, 201)))
    const outside = await req("POST", "/nodes", { nodeKind: "idea", title: "框外", x: 650, y: 0 }, 201)
    await req("PATCH", "/canvas/layout", { space: "none", frames: [], nodes: members.map((node, i) => ({
      id: node.id, x: i * 200, y: 80, frameId: frame.id, expectedLayoutRevision: node.layoutRevision,
    })) })
    await page.addInitScript(() => localStorage.setItem("remy.space", "none"))
    await page.goto("/canvas")
    const layers = page.getByRole("region", { name: "图层" })
    await layers.locator(".layer-row").filter({ hasText: frame.title }).click()
    const tray = page.getByRole("group", { name: "画布选择操作" })
    const writes: { nodeIds: string[] }[] = []
    page.on("request", (r) => {
      if (r.method() === "POST" && /evolution\/(un)?freeze$/.test(r.url())) writes.push(r.postDataJSON())
    })
    const freeze = tray.getByRole("button", { name: "冻结", exact: true })
    const release = Promise.withResolvers<void>()
    const refreshing = page.waitForRequest((r) => r.url().endsWith("/canvas?space=none"))
    await page.route("**/api/canvas?space=none", async (route) => {
      const response = await route.fetch()
      await release.promise
      await route.fulfill({ response })
    }, { times: 1 })
    await freeze.click()
    await refreshing
    assert.ok(await freeze.isDisabled())
    await freeze.evaluate((el: HTMLButtonElement) => el.click())
    assert.equal(writes.length, 1)
    release.resolve()
    const unfreeze = tray.getByRole("button", { name: "解冻", exact: true })
    await page.route("**/api/evolution/unfreeze", (route) => route.fulfill({
      status: 503, json: { error: { code: "busy", message: "解冻稍后再试" } },
    }), { times: 1 })
    await unfreeze.click()
    await page.getByText("解冻稍后再试", { exact: true }).waitFor()
    await unfreeze.click()
    await tray.getByRole("button", { name: "冻结", exact: true }).waitFor()
    assert.deepEqual(writes.map((body) => body.nodeIds.sort()), [members, members, members].map((group) => group.map((n) => n.id).sort()))
    assert.equal((await req("GET", "/nodes/" + outside.id)).node.status, "open")
  })

  it("方向键连按合并为一次版本保存，移动矩形框时成员一起移动并在刷新后保留", async (t) => {
    const { page, req } = await workbench(t)
    const p = (await req("GET", "/projects")).find(
      (p: Project) => p.name === "UGC 写作助手",
    )
    const read = (): Promise<Canvas> => req("GET", "/canvas?space=" + p.id)
    const initial = await read()
    const frame = initial.frames.find((f) => f.title === "选题与提案")!
    const members = initial.nodes.filter((n) => n.canvasFrameId === frame.id)
    assert.equal(members.length, 4)
    await page.addInitScript(
      (id) => localStorage.setItem("remy.space", id),
      p.id,
    )
    await page.goto("/canvas")
    const item = (id: string) => page.getByTestId("rf__node-" + id)
    await item(frame.id).locator(".frame-handle").click()
    await item(frame.id).focus()
    const requests: LayoutPatch[] = []
    page.on("request", (r) => {
      if (r.method() === "PATCH" && r.url().endsWith("/api/canvas/layout"))
        requests.push(r.postDataJSON())
    })
    const saved = () =>
      page.waitForResponse(
        (r) => r.url().endsWith("/api/canvas/layout") && r.status() === 200,
      )
    const frameSaved = saved()
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("ArrowRight")
    await frameSaved
    assert.equal(requests.length, 1)
    assert.equal(
      requests[0].frames[0].expectedLayoutRevision,
      frame.layoutRevision,
    )
    assert.equal(requests[0].nodes.length, members.length)
    const persisted = await read()
    assert.equal(
      persisted.frames.find((n) => n.id === frame.id)!.x,
      frame.x + 10,
    )
    for (const member of members) {
      const current = persisted.nodes.find((n) => n.id === member.id)!
      assert.deepEqual(
        [current.x, current.canvasFrameId, current.layoutRevision],
        [member.x + 10, frame.id, member.layoutRevision + 1],
      )
    }
    await page.reload()
    const tile = item(members[0].id)
    await tile.click()
    await tile.focus()
    const nodeSaved = saved()
    await page.keyboard.press("ArrowDown")
    await nodeSaved
    await page.reload()
    await tile.waitFor()
    const position = await tile.evaluate((el) => {
      const matrix = new DOMMatrix(getComputedStyle(el).transform)
      return [matrix.m41, matrix.m42]
    })
    assert.deepEqual(position, [members[0].x + 10, members[0].y + 5])
    assert.equal(requests.length, 2)
    assert.equal(
      requests[1].nodes[0].expectedLayoutRevision,
      members[0].layoutRevision + 1,
    )
  })

  it("连续微调两张卡片，延迟第一份回包时第二张卡保持新坐标", async (t) => {
    const { page, req } = await workbench(t)
    const project = (await req("GET", "/projects"))[0]
    const before: Canvas = await req("GET", "/canvas?space=" + project.id)
    const [a, b] = before.nodes.slice(0, 2)
    await page.goto("/canvas")
    const posted = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
    const ids: string[] = []
    await page.route("**/canvas/layout", async (route) => {
      ids.push(route.request().postDataJSON().nodes[0].id)
      const response = await route.fetch()
      if (ids.length === 1) {
        posted.resolve()
        await release.promise
      } else {
        second.resolve()
        await finish.promise
      }
      await route.fulfill({ response })
    })
    const card = (id: string) => page.getByTestId("rf__node-" + id)
    await card(a.id).click()
    await card(a.id).press("ArrowRight")
    await posted.promise
    try {
      await card(b.id).click()
      await card(b.id).press("ArrowDown")
      await page.waitForFunction(({ id, y }) => {
        const el = document.querySelector<HTMLElement>(`[data-id="${id}"]`)
        return el && new DOMMatrix(el.style.transform).m42 === y
      }, { id: b.id, y: b.y + 5 })
      // Give the second keyboard batch time to reach the queue while A is still on the wire.
      await page.waitForTimeout(250)
      assert.deepEqual(ids, [a.id])
    } finally { release.resolve() }
    await second.promise
    const done = page.waitForResponse((r) => r.url().endsWith("/canvas/layout") && r.request().postDataJSON().nodes[0].id === b.id)
    try {
      assert.equal(await card(b.id).evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m42), b.y + 5)
    } finally { finish.resolve() }
    await done
    await page.waitForLoadState("networkidle")
    const after: Canvas = await req("GET", "/canvas?space=" + project.id)
    for (const [node, x, y] of [[a, a.x + 5, a.y], [b, b.x, b.y + 5]] as const) {
      const saved = after.nodes.find((n) => n.id === node.id)!
      assert.deepEqual([saved.x, saved.y], [x, y])
      assert.deepEqual(await card(node.id).evaluate((el) => {
        const pose = new DOMMatrix(getComputedStyle(el).transform)
        return [pose.m41, pose.m42]
      }), [x, y])
    }
  })

  it("框内卡片下移后首个回包未到即右移整框，成员坐标叠加不回退", async (t) => {
    const { page, req } = await workbench(t)
    const project = (await req("GET", "/projects"))[0]
    const before: Canvas = await req("GET", "/canvas?space=" + project.id)
    const frame = before.frames.find((f) => f.title === "选题与提案")!
    const member = before.nodes.find((n) => n.canvasFrameId === frame.id)!
    await page.goto("/canvas")
    const firstPosted = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<void>()
    let count = 0
    await page.route("**/canvas/layout", async (route) => {
      count++
      const response = await route.fetch()
      if (count === 1) {
        firstPosted.resolve()
        await releaseFirst.promise
      }
      await route.fulfill({ response })
    })
    const card = page.getByTestId("rf__node-" + member.id)
    const frameNode = page.getByTestId("rf__node-" + frame.id)
    await card.click()
    await card.press("ArrowDown")
    await firstPosted.promise
    const secondDone = page.waitForResponse((r) => r.url().endsWith("/canvas/layout") && r.request().postDataJSON().frames.length > 0)
    try {
      await frameNode.locator(".frame-handle").click()
      await frameNode.press("ArrowRight")
      await page.waitForTimeout(250)
    } finally {
      releaseFirst.resolve()
    }
    await secondDone
    await page.waitForLoadState("networkidle")
    const after: Canvas = await req("GET", "/canvas?space=" + project.id)
    const saved = after.nodes.find((n) => n.id === member.id)!
    assert.deepEqual([saved.x, saved.y], [member.x + 5, member.y + 5])
  })

  function canvasLayout({ nodes, frames }: Canvas) {
    return {
      nodes: nodes.map(({ id, x, y, canvasFrameId }) => ({ id, x, y, canvasFrameId })),
      frames: frames.map(({ id, x, y, width, height }) => ({ id, x, y, width, height })),
    }
  }

  async function checkFrameContents(page: Page, canvas: Canvas) {
    const item = (id: string) => page.getByTestId("rf__node-" + id)
    for (const frame of canvas.frames) {
      const members = canvas.nodes.filter((node) => node.canvasFrameId === frame.id)
      const header = item(frame.id).locator(".frame-handle")
      await header.getByText(String(members.length), { exact: true }).waitFor()
      const title = (await header.boundingBox())!
      const box = (await item(frame.id).boundingBox())!
      for (const node of members) {
        const card = (await item(node.id).boundingBox())!
        assert.ok(card.x > box.x && card.x + card.width < box.x + box.width, node.title + " 应在框的左右边界内")
        assert.ok(card.y > title.y + title.height, node.title + " 应留出框标题的位置")
        assert.ok(card.y + card.height < box.y + box.height, node.title + " 应完整显示在框内")
      }
    }
  }

  it("整理先提交键盘微调，再一次保存框与卡片，撤销和重做保留尺寸与归属", async (t) => {
    const { page, req } = await workbench(t)
    await page.emulateMedia({ reducedMotion: "reduce" })
    const project = (await req("GET", "/projects"))[0]
    await req("POST", "/nodes", { projectId: project.id, nodeKind: "idea", title: "框外议题", x: 80, y: 620 }, 201)
    const empty = await req("POST", "/frames", {
      projectId: project.id, title: "空框", x: 600, y: 620, width: 420, height: 210,
    }, 201)
    const read = (): Promise<Canvas> => req("GET", "/canvas?space=" + project.id)
    const base = await read()
    const n = base.nodes.find((n) => n.canvasFrameId)!
    await page.goto("/canvas")
    const card = page.getByTestId("rf__node-" + n.id)
    await card.click()
    await card.focus()
    const patches: LayoutPatch[] = []
    page.on("request", (r) => { if (r.url().endsWith("/canvas/layout")) patches.push(r.postDataJSON()) })
    const arrange = page.getByRole("button", { name: "一键整理", exact: true })
    await card.press("ArrowRight")
    await arrange.click()
    const undo = page.locator("[data-sonner-toast]:not([data-removed=true])").getByRole("button", { name: "撤销", exact: true })
    await undo.waitFor()
    assert.equal(patches.length, 2)
    assert.equal(patches[1].nodes.find((v) => v.id === n.id)?.expectedLayoutRevision, n.layoutRevision + 1)
    const moved = await read()
    const assignments = new Map(base.nodes.map((v) => [v.id, v.canvasFrameId]))
    assert.deepEqual(new Map(patches[1].nodes.map((v) => [v.id, v.frameId])), assignments)
    assert.deepEqual(new Map(moved.nodes.map((v) => [v.id, v.canvasFrameId])), assignments)
    const kept = moved.frames.find((f) => f.id === empty.id)!
    assert.deepEqual([kept.width, kept.height], [420, 220])
    await checkFrameContents(page, moved)
    const reverted = page.waitForResponse((r) => r.url().endsWith("/history/undo") && r.ok())
    await undo.click()
    await reverted
    await undo.waitFor({ state: "hidden" })
    const nudged = canvasLayout(base)
    nudged.nodes.find((v) => v.id === n.id)!.x += 5
    assert.deepEqual(canvasLayout(await read()), nudged)
    const redone = page.waitForResponse((r) => r.url().endsWith("/history/redo") && r.ok())
    await page.keyboard.press("Shift+Control+z")
    await redone
    await page.getByText("已重做调整布局", { exact: true }).waitFor()
    assert.deepEqual(canvasLayout(await read()), canvasLayout(moved))
    await checkFrameContents(page, moved)
    assert.equal(patches.length, 2)
  })

  it("整理只需扩宽或加高框时仍保存，重复整理不再写入", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "单框整理" }, 201)
    const frame = await req("POST", "/frames", {
      projectId: project.id, title: "小框", x: 350, y: 180, width: 160, height: 96,
    }, 201)
    const node = await req("POST", "/nodes", {
      projectId: project.id, nodeKind: "task", title: "核对本周的选题反馈并把仍有疑问的地方汇总到复盘材料",
      bodyMd: "逐项标记需要补充的资料，记录反馈来源和下一步的跟进计划。",
    }, 201)
    await req("PATCH", "/canvas/layout", {
      space: project.id, frames: [],
      nodes: [{ id: node.id, x: frame.x, y: frame.y, frameId: frame.id, expectedLayoutRevision: node.layoutRevision }],
    })
    await openCanvasAtActualSize(page, project.id)
    const card = page.getByTestId("rf__node-" + node.id)
    const arrange = page.getByRole("button", { name: "一键整理", exact: true })
    const undo = page.locator("[data-sonner-toast]:not([data-removed=true])").getByRole("button", { name: "撤销", exact: true })
    const read = (): Promise<Canvas> => req("GET", "/canvas?space=" + project.id)
    const patches: LayoutPatch[] = []
    page.on("request", (r) => { if (r.url().endsWith("/canvas/layout")) patches.push(r.postDataJSON()) })
    await card.waitFor()
    await arrange.click()
    await undo.waitFor()
    const arranged = await read()
    assert.equal(arranged.nodes[0].canvasFrameId, frame.id)
    await checkFrameContents(page, arranged)
    // 保持整理后的所有坐标不动，每次只缩小一个尺寸。
    for (const side of ["width", "height"] as const) {
      const { id, x, y, width, height, layoutRevision } = (await read()).frames[0]
      assert.ok(arranged.frames[0][side] > frame[side])
      await req("PATCH", "/canvas/layout", {
        space: project.id, nodes: [],
        frames: [{ id, x, y, width, height, [side]: frame[side], expectedLayoutRevision: layoutRevision }],
      })
      await page.reload()
      await card.waitFor()
      await arrange.click()
      await undo.waitFor()
      assert.equal(patches.at(-1)!.frames[0].expectedLayoutRevision, layoutRevision + 1)
      assert.deepEqual(canvasLayout(await read()), canvasLayout(arranged))
      await checkFrameContents(page, arranged)
    }
    await arrange.click()
    await undo.waitFor({ state: "hidden" })
    assert.equal(patches.length, 3)
  })

  it("整理失败时撤回预览，冲突使用快照，其他错误只重读原空间", async (t) => {
    const { page, req } = await workbench(t)
    const p = (await req("GET", "/projects"))[0]
    const path = "/canvas?space=" + p.id
    let snapshot: Canvas = await req("GET", path)
    await page.goto("/canvas")
    const frame = page.getByTestId("rf__node-" + snapshot.frames[0].id)
    await frame.waitFor()
    await page.waitForLoadState("networkidle")
    let reads = 0
    page.on("request", (r) => { if (r.url().endsWith(path)) reads++ })
    for (const status of [409, 500]) {
      // 模拟另一个窗口先缩框并移出一张卡，页面必须采用最新尺寸和成员。
      const f = snapshot.frames[0]
      const members = snapshot.nodes.filter((n) => n.canvasFrameId === f.id)
      const node = members[0]
      const width = f.width - 40, height = f.height - 30
      const x = f.x, y = f.y + f.height + 20
      snapshot = await req("PATCH", "/canvas/layout", {
        space: p.id,
        frames: [{ id: f.id, x: f.x, y: f.y, width, height, expectedLayoutRevision: f.layoutRevision }],
        nodes: [{ id: node.id, x, y, frameId: null, expectedLayoutRevision: node.layoutRevision }],
      })
      if (status === 500) {
        await page.route("**/canvas/layout", (route) => route.fulfill({
          status, json: { error: { code: "internal_error", message: "测试布局失败" } },
        }), { times: 1 })
      }
      const response = page.waitForResponse((r) => r.url().endsWith("/canvas/layout"))
      await page.getByRole("button", { name: "一键整理", exact: true }).click()
      assert.equal((await response).status(), status)
      await frame.locator(".frame-handle").getByText(String(members.length - 1), { exact: true }).waitFor()
      await page.waitForFunction(() => !document.querySelector(".arranging"))
      assert.deepEqual(await frame.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]), [width, height])
      assert.deepEqual(await page.getByTestId("rf__node-" + node.id).evaluate((el) => {
        const position = new DOMMatrix(el.style.transform)
        return [position.e, position.f]
      }), [x, y])
      assert.equal(await page.getByRole("button", { name: "撤销", exact: true }).count(), 0)
      assert.equal(reads, status === 409 ? 0 : 1)
    }
  })

  it("整理回包到达前切换空间，按服务器最新布局刷新原空间", async (t) => {
    const { page, req } = await workbench(t)
    const [project] = await req("GET", "/projects")
    const path = "/canvas?space=" + project.id
    const applied = Promise.withResolvers<Canvas>(), release = Promise.withResolvers<void>()
    await page.goto("/canvas")
    await page.route("**/canvas/layout", async (route) => {
      const response = await route.fetch()
      applied.resolve(await response.json())
      await release.promise
      await route.fulfill({ response })
    })
    await page.getByRole("button", { name: "一键整理", exact: true }).click()
    const arranged = await applied.promise
    const node = arranged.nodes[0]
    const moved = { id: node.id, x: node.x + 33, y: node.y, frameId: null, expectedLayoutRevision: node.layoutRevision }
    try {
      await pick(page, "切换工作空间", "无项目")
      await req("PATCH", "/canvas/layout", { space: project.id, nodes: [moved], frames: [] })
    } finally { release.resolve() }
    await page.waitForResponse((r) => r.url().endsWith(path) && r.ok())
    assert.equal(await page.getByRole("button", { name: "撤销", exact: true }).count(), 0)
    await pick(page, "切换工作空间", project.name)
    const card = page.getByTestId("rf__node-" + node.id)
    await card.waitFor()
    assert.equal(await card.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41), moved.x)
  })

  it("自定义项目自动使用项目轨道，从顶栏直接新增泳道列，支持六色键盘选择并用 Enter 保存", async (t) => {
    const { page, req } = await workbench(t)
    const project = (await req("GET", "/projects"))[0]
    await req("PUT", "/projects/" + project.id + "/board-mode", { mode: "custom" })
    await page.goto("/board")
    const received = page.waitForResponse((r) => r.url().includes("/board?track=project&filter=" + project.id))
    await pick(page, "项目筛选", project.name)
    await received
    assert.equal(await page.getByLabel("看板轨道").count(), 0)
    await page.getByRole("button", { name: "项目操作" }).press("ArrowDown")
    const menu = page.getByRole("menu")
    assert.ok(await menu.getByRole("menuitem", { name: "恢复全局模板" }).isEnabled())
    await page.keyboard.press("Escape")
    await menu.waitFor({ state: "hidden" })
    await page.getByRole("button", { name: "新增泳道列", exact: true }).press("Enter")
    const dialog = page.getByRole("dialog", { name: "新增泳道列" })
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const initial = await dialog.boundingBox()
    await pick(page, "列类型", "进行")
    await dialog.getByLabel("列名", { exact: true }).fill("色板测试")
    const group = dialog.getByRole("radiogroup", { name: "标识颜色" })
    assert.equal(await group.getByRole("radio").count(), 6)
    const muted = group.getByRole("radio", { name: "岩雾" })
    assert.ok(await muted.isChecked())
    await muted.focus()
    await page.keyboard.press("ArrowRight")
    assert.ok(await group.getByRole("radio", { name: "薰衣草" }).isChecked())
    assert.deepEqual(await dialog.boundingBox(), initial)
    const saved = page.waitForResponse((r) => r.url().endsWith("/board/columns") && r.request().method() === "POST")
    await page.keyboard.press("Enter")
    const { id } = await (await saved).json()
    const board = await req("GET", "/board?track=project&filter=" + project.id)
    const column = board.columns.find((c: { id: string }) => c.id === id)
    assert.equal(column.colorToken, "primary")
    assert.equal(column.projectId, project.id)
  })

  it("任务详情显示归档父需求且禁止跳转，普通与减少动态效果均可阅读", async (t) => {
    const { page, req, db } = await workbench(t)
    const id = db
      .prepare("SELECT id FROM nodes WHERE node_kind='requirement'")
      .get()!.id
    await req("DELETE", "/nodes/" + id)
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion })
      await page.goto("/board")
      await page
        .getByRole("button", { name: "整理三种开场样例", exact: true })
        .click()
      const inspector = page.locator("aside.inspector")
      await inspector.getByRole("button", { name: "执行日志" }).click()
      await page.getByRole("tab", { name: "流转日志／追溯" }).click()
      const parent = page.getByRole("button", {
        name: "建立可复用的稿件结构（已归档）", exact: true,
      })
      await parent.waitFor()
      assert.equal(await parent.isDisabled(), true)
      await page.waitForFunction(
        () =>
          getComputedStyle(document.querySelector("aside.inspector")!)
            .opacity === "1",
      )
      assert.doesNotMatch(await inspector.innerText(), /独立 Task/)
    }
  })

  it("清空和重载后，同一示例 ID 的编辑器显示新载入的正文", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left" })
    await page.goto("/board")
    const title = "准备周五复盘提纲"
    const seed = async (label: string) => {
      await chooseDockItem(page, "工作台设置")
      await page
        .getByRole("dialog")
        .getByRole("button", { name: label })
        .click()
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: label })
        .click()
      await page.getByRole("dialog").waitFor({ state: "hidden" })
    }
    for (const op of ["重载示例", "清空示例"]) {
      await page.getByRole("button", { name: title, exact: true }).click()
      const input = page
        .locator("aside.inspector")
        .getByLabel("标题", { exact: true })
      await input.fill("")
      await page.getByRole("status").filter({ hasText: "请填写标题" }).waitFor()
      await seed(op)
      if (op === "清空示例") await seed("重载示例")
      await page.getByRole("button", { name: title, exact: true }).click()
      await input.waitFor()
      assert.equal(await input.inputValue(), title)
      await page.getByLabel("关闭详情").click()
      await page.locator("aside.inspector").waitFor({ state: "hidden" })
    }
  })

  it("设计台和看板独立记忆项目，直达链接、模板和新建任务使用当前视图", async (t) => {
    const { page, req } = await workbench(t)
    const [a, b] = await req("GET", "/projects")
    await page.addInitScript((id) => localStorage.setItem("remy.space", id), a.id)
    await page.goto("/board?project=" + b.id)
    const dock = page.getByRole("navigation", { name: "工作台导航" })
    const filter = dock.getByRole("combobox", { name: "项目筛选", exact: true })
    const space = dock.getByRole("combobox", { name: "切换工作空间" })
    assert.equal(await shown(filter), b.name)
    assert.equal(await page.getByRole("combobox").count(), 1)
    const settings = dock.getByRole("button", { name: "项目设置" })
    await settings.click()
    const dialog = page.getByRole("dialog", { name: "编辑项目" })
    assert.equal(await dialog.getByLabel("项目名").inputValue(), b.name)
    await dialog.getByRole("button", { name: "取消" }).click()
    await dialog.waitFor({ state: "hidden" })
    const checkNewTask = async (project: string, name = "新建 Task") => {
      await page.getByRole("button", { name, exact: true }).click()
      const form = page.getByRole("dialog", { name: "新建 Task" })
      assert.equal(await shown(form.getByRole("combobox", { name: "所属项目" })), project)
      await page.keyboard.press("Escape")
      await form.waitFor({ state: "hidden" })
    }
    await checkNewTask(b.name)
    await dock.getByRole("button", { name: "菜品设计台" }).click()
    assert.equal(await shown(space), a.name)
    await space.click()
    assert.equal(await page.getByRole("option", { name: "全部项目" }).count(), 0)
    await page.keyboard.press("Escape")
    await dock.getByRole("button", { name: "后厨看板" }).click()
    assert.equal(await shown(filter), b.name)
    for (const name of ["无项目", "全部项目"]) {
      await pick(page, "项目筛选", name)
      assert.ok(await settings.isDisabled())
      await dock.getByRole("button", { name: "项目操作" }).click()
      for (const op of ["编辑项目", "自定义项目模板"])
        assert.ok(await page.getByRole("menuitem", { name: op }).isDisabled())
      await page.keyboard.press("Escape")
      await checkNewTask("无项目")
    }
    await checkNewTask("无项目", "在无项目新建 Task")
    await checkNewTask(a.name, "在" + a.name + "新建 Task")
    assert.equal(await page.evaluate(() => localStorage.getItem("remy.space")), a.id)
    // 普通视图切换恢复 A，主动点击统计要定位到当前看板的 B。
    await pick(page, "项目筛选", b.name)
    await page.getByRole("button", { name: /^需求 \d+/ }).click()
    assert.equal(await shown(space), b.name)
    assert.equal(await page.evaluate(() => localStorage.getItem("remy.space")), b.id)
    await page.goto("/canvas?project=" + b.id)
    assert.equal(await shown(space), b.name)
  })

  it("直达看板后切换工具组会滑入，减少动态效果时仅淡入", async (t) => {
    const { page } = await workbench(t)
    await page.goto("/board")
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion })
      const toggle = page.getByRole("button", { name: "尺寸", exact: true })
      const start = await toggle.evaluate(async (button) => {
        button.click()
        await new Promise<number>(requestAnimationFrame)
        const panel = document.querySelector('[aria-label="看板密度"]')!.parentElement!
        const animation = panel.getAnimations()[0]
        const effect = animation.effect as KeyframeEffect
        const first = effect.getKeyframes()[0]
        return { opacity: Number(first.opacity), x: new DOMMatrix(String(first.transform)).m41 }
      })
      assert.equal(start.opacity, 0)
      assert.equal(start.x > 0, reducedMotion === "no-preference")
      await boardTools(page, "筛选")
    }
  })

  it("筛选和尺寸切换只呈现一组工具，保留快捷筛选、空项目、密度和缩放", async (t) => {
    const { page } = await workbench(t)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/board")
    const size = page.getByRole("button", { name: "尺寸", exact: true })
    const quick = page.getByRole("button", { name: "S/P0/P1", exact: true })
    const group = (name: string) => page.getByRole("group", { name, exact: true })
    const checkGroups = async (choices: string, actions: string) => {
      let end: number | undefined
      for (const name of ["看板工具", choices, actions]) {
        const controls = group(name)
        const box = (await controls.boundingBox())!
        if (end !== undefined) assert.ok(box.x - end >= 12, name)
        end = box.x + box.width
        const gap = await controls.evaluate((el) => parseFloat(getComputedStyle(el).columnGap))
        assert.equal(gap, 0, name)
        const buttons = controls.getByRole("button")
        assert.ok(await buttons.evaluateAll((items) => items.every((button) =>
          button.getBoundingClientRect().height === 28)), name)
        if (name === actions) {
          assert.equal(await controls.evaluate((el) => getComputedStyle(el).outlineWidth), "1px")
          assert.equal(await controls.locator("[data-slot=separator]").count(), await buttons.count() - 1)
        } else {
          assert.ok(await buttons.evaluateAll((items) => items.every((button) =>
            getComputedStyle(button).borderTopWidth === "1px")), name)
        }
      }
      assert.equal(await group(actions).locator("[aria-pressed]").count(), 0)
    }
    await size.waitFor()
    await page.evaluate(() => document.fonts.ready)
    await checkGroups("快捷筛选", "筛选操作")
    const fills = await group("看板工具").getByRole("button").evaluateAll((buttons) =>
      buttons.map((button) => getComputedStyle(button).backgroundColor))
    assert.notEqual(fills[0], fills[1])
    await size.click()
    await checkGroups("看板密度", "看板缩放")
    await boardTools(page, "筛选")
    await page.setViewportSize({ width: 390, height: 844 })
    for (const name of ["快捷筛选", "筛选操作"]) {
      const box = (await group(name).boundingBox())!
      assert.ok(box.x >= 0 && box.x + box.width <= 390, name)
    }
    await quick.click()
    await page.getByRole("button", { name: "显示空项目" }).click()
    await size.click()
    assert.equal(await quick.count(), 0)
    await page.getByRole("button", { name: "宽览", exact: true }).click()
    await page.getByRole("button", { name: "放大看板" }).click()
    await boardTools(page, "筛选")
    assert.equal(await page.getByRole("button", { name: "放大看板" }).count(), 0)
    assert.equal(await quick.getAttribute("aria-pressed"), "true")
    await page.getByRole("button", { name: "隐藏空项目" }).waitFor()
    await size.click()
    assert.equal(await page.getByRole("button", { name: "宽览" }).getAttribute("aria-pressed"), "true")
    assert.equal(await page.getByRole("button", { name: /还原至/ }).innerText(), "110%")
    for (const name of ["新增泳道列", "新建 Task", "放大看板", "紧凑"]) {
      const box = (await page.getByRole("button", { name, exact: true }).boundingBox())!
      assert.ok(box.x >= 0 && box.x + box.width <= 390, name)
    }
  })

  it("切换工作空间不收窄看板，可切回全部项目；左栏展开保留详情并可查看需求来源与子 Task", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left", navCollapsed: false })
    const projects = await req("GET", "/projects")
    const ugc = projects.find((p: Project) => p.name === "UGC 写作助手")
    const canvasRequests: string[] = []
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/canvas")
        canvasRequests.push(r.url())
    })
    await page.addInitScript(() => localStorage.setItem("remy.space", "none"))
    await page.goto("/board")
    const space = page.getByLabel("切换工作空间", { exact: true })
    const filter = page.getByLabel("项目筛选", { exact: true })
    assert.equal(await shown(filter), "全部项目")
    assert.equal(await space.count(), 0)
    await pick(page, "项目筛选", "无项目")
    await page.getByRole("button", { name: "准备周五复盘提纲", exact: true }).waitFor()
    await pick(page, "项目筛选", ugc.name)
    await page.getByRole("button", { name: "整理三种开场样例", exact: true }).waitFor()
    assert.equal(await shown(filter), ugc.name)
    await pick(page, "项目筛选", "全部项目")
    await page
      .getByRole("button", { name: "整理三种开场样例", exact: true })
      .click()
    const inspector = page.locator("aside.inspector")
    await inspector.getByRole("toolbar").waitFor()
    assert.deepEqual(canvasRequests, [])
    await page.getByLabel("折叠浮栏").click()
    const expand = page.getByRole("button", { name: "展开工作台导航" })
    assert.equal(await expand.getAttribute("type"), "button")
    await expand.click()
    await inspector.getByRole("button", { name: "执行日志" }).click()
    await page.getByRole("tab", { name: "流转日志／追溯" }).click()
    await page
      .getByRole("button", { name: "建立可复用的稿件结构", exact: true })
      .click()
    await inspector.getByRole("button", { name: "来源与子 Task" }).click()
    const sources = page.locator(".detail-subpanel[data-open]")
    await sources.getByRole("button", { name: /整理三种开场样例/ }).waitFor()
    assert.ok(await sources.getByRole("button", { name: /核对案例引用清单/ }).isVisible())
    assert.equal(await sources.getByRole("button", { name: "执行浮窗" }).count(), 0)
    assert.equal(await page.evaluate(() => localStorage.getItem("remy.space")), "none")
    await page.getByRole("navigation").getByRole("button", { name: "菜品设计台" }).click()
    assert.equal(await shown(space), "无项目")
  })


  it("检视器占用 Dock 一侧时 Dock 收起且无原生控件，Esc 关闭面板，弹窗关闭时播放退场动画", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "right", navCollapsed: false })
    await page.goto("/board")
    await page.getByRole("heading", { name: "后厨看板" }).waitFor()
    assert.equal(await page.locator("select, details, progress").count(), 0)
    const primary = page.getByRole("button", { name: "新建 Task", exact: true })
    const paint = () =>
      primary.evaluate((el) => {
        const s = getComputedStyle(el)
        return [s.backgroundColor, s.color]
      })
    assert.deepEqual(await paint(), ["rgb(109, 74, 255)", "rgb(255, 255, 255)"])

    const dock = page.locator('nav[aria-label="工作台导航"]')
    await page
      .getByRole("button", { name: "整理三种开场样例", exact: true })
      .click()
    const inspector = page.locator("aside.inspector")
    await inspector.getByRole("toolbar").waitFor()
    await page.waitForFunction(
      () => document.querySelector('nav[aria-label="工作台导航"]')?.hasAttribute("inert"),
    )
    assert.equal(await dock.boundingBox(), null, "Dock 不得压在检视器上")
    await inspector.getByRole("button", { name: "收起面板并显示导航" }).click()
    await inspector.waitFor({ state: "hidden" })
    assert.equal(await dock.getAttribute("inert"), null)

    await page
      .getByRole("button", { name: "整理三种开场样例", exact: true })
      .click()
    await inspector.getByRole("toolbar").waitFor()
    await page.waitForFunction(() => getComputedStyle(document.querySelector("aside.inspector")!).opacity === "1")
    const fading = inspector.evaluate(async (el) => {
      while (el.isConnected) {
        const opacity = Number(getComputedStyle(el).opacity)
        if (opacity > 0 && opacity < 1) return true
        await new Promise(requestAnimationFrame)
      }
      return false
    })
    await page.keyboard.press("Escape")
    assert.ok(await fading, "右抽屉在卸载前淡出")
    await inspector.waitFor({ state: "hidden" })
    assert.ok(await page.getByRole("button", { name: "整理三种开场样例", exact: true })
      .evaluate((el) => el === document.activeElement))

    await chooseDockItem(page, "工作台设置")
    const dialog = page.getByRole("dialog")
    await dialog.getByRole("button", { name: "重载示例" }).waitFor()
    await Promise.all([
      page.waitForSelector('[role="dialog"][data-ending-style]', { state: "attached" }),
      page.keyboard.press("Escape"),
    ])
    await dialog.waitFor({ state: "hidden" })

    await req("PATCH", "/settings", { theme: "dark" })
    await page.reload()
    await primary.waitFor()
    assert.deepEqual(await paint(), ["rgb(116, 84, 255)", "rgb(255, 255, 255)"])
  })

  it("导入本地 Markdown 时保留当前草稿，追加内容可持久化", async (t) => {
    const { page, req } = await workbench(t)
    await page.goto("/canvas")
    await page.getByRole("heading", { name: "菜品设计台" }).waitFor()
    await page.keyboard.press("Control+j")
    const editor = page.getByLabel("草稿正文")
    const original = await editor.inputValue()
    const choose = page.waitForEvent("filechooser")
    await page.getByRole("button", { name: "追加 Markdown" }).click()
    await (await choose).setFiles({
      name: "plan.md", mimeType: "text/markdown", buffer: Buffer.from("## 这周的验收清单"),
    })
    await page.waitForFunction(() => document.querySelector("textarea")?.value.endsWith("## 这周的验收清单"))
    await editor.press("Control+s")
    await page.waitForFunction(() => !localStorage.getItem("remy.scratchpad.entry.seed_draft_1"))
    assert.equal((await req("GET", "/drafts/seed_draft_1")).bodyMd, original + "\n\n## 这周的验收清单")
  })

  it("草稿簿输入后立即刷新内容仍在，并按二级标题批量转换为提案与 MD 矩形框", async (t) => {
    const { page, req } = await workbench(t)
    await page.setViewportSize({ width: 1024, height: 640 })
    const ugc = (await req("GET", "/projects")).find(
      (p: Project) => p.name === "UGC 写作助手",
    )
    await page.goto("/canvas")
    await page.getByRole("heading", { name: "菜品设计台" }).waitFor()
    await page.keyboard.press("Control+j")
    const pad = page.getByRole("complementary", { name: "草稿簿" })
    const editor = pad.getByLabel("草稿正文")
    await editor.waitFor()
    const original = await editor.inputValue()
    assert.match(original, /## 新手最怕的第一句话/)
    await editor.fill(original + "\n\n刷新前的临时想法")
    await page.reload()
    await page.getByRole("heading", { name: "菜品设计台" }).waitFor()
    await page.keyboard.press("Control+j")
    await editor.waitFor()
    assert.match(await editor.inputValue(), /刷新前的临时想法/)
    await editor.press("Control+s")
    await page.waitForFunction(() => !localStorage.getItem("remy.scratchpad.entry.seed_draft_1"))
    const synced = await req("GET", "/drafts/seed_draft_1")
    assert.match(synced.bodyMd, /刷新前的临时想法/)

    await pad.getByRole("button", { name: "转换为节点" }).click()
    const dialog = page.getByRole("dialog", { name: "转换为节点" })
    await dialog.getByText("仅生成勾选条目，整篇草稿随后清空").waitFor()
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const initial = (await dialog.boundingBox())!
    assert.ok(Math.abs(initial.height - (page.viewportSize()!.height - 200)) <= 2)
    assert.equal(initial.width, 560)
    const footer = dialog.locator('[data-slot="dialog-footer"]')
    const footerBox = (await footer.boundingBox())!
    assert.ok(footerBox.y + footerBox.height <= initial.y + initial.height)
    for (const name of ["整篇转换", "按结构拆分"]) {
      await dialog.getByRole("button", { name, exact: true }).click()
      assert.deepEqual(await dialog.boundingBox(), initial)
    }
    await dialog.getByRole("radio", { name: "Task", exact: true }).check()
    assert.equal(await dialog.getByLabel("挂到需求").isEnabled(), true)
    assert.deepEqual(await dialog.boundingBox(), initial)
    await dialog.getByRole("radio", { name: "提案", exact: true }).check()
    assert.deepEqual(await dialog.boundingBox(), initial)
    // Narrow 460x500 viewport: switching Proposal -> Requirement must not wrap footer or shift Cancel button.
    const desktopViewport = page.viewportSize()!
    await page.setViewportSize({ width: 460, height: 500 })
    const narrowFooterBefore = (await footer.boundingBox())!
    const cancelBtn = dialog.getByRole("button", { name: "取消", exact: true })
    const cancelBefore = (await cancelBtn.boundingBox())!
    await dialog.getByRole("radio", { name: "需求", exact: true }).check()
    assert.deepEqual(await footer.boundingBox(), narrowFooterBefore)
    const cancelAfter = (await cancelBtn.boundingBox())!
    assert.equal(cancelAfter.y, cancelBefore.y)
    assert.equal(cancelAfter.height, cancelBefore.height)
    await dialog.getByRole("radio", { name: "提案", exact: true }).check()
    await page.setViewportSize(desktopViewport)
    assert.deepEqual(await dialog.boundingBox(), initial)
    await dialog.getByRole("button", { name: /预览 ·/ }).click()
    await dialog.getByLabel("第 3 条标题").waitFor()
    const body = dialog.locator(".convert-body")
    assert.ok(await body.evaluate((el) => {
      el.scrollTop = el.scrollHeight
      return el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1
    }))
    assert.deepEqual(await dialog.boundingBox(), initial)
    assert.deepEqual(await footer.boundingBox(), footerBox)
    const selects = await dialog.getByRole("combobox").all()
    assert.ok(selects.length)
    for (const trigger of selects) assert.equal((await trigger.boundingBox())!.height, 32)
    assert.equal(await dialog.getByRole("checkbox", { name: "多项收进矩形框" }).isChecked(), false)
    await dialog.getByRole("checkbox", { name: "多项收进矩形框" }).check()
    await dialog.getByRole("button", { name: "生成 3 个提案" }).click()
    await dialog.waitFor({ state: "hidden" })
    let draft = await req("GET", "/drafts/seed_draft_1")
    for (let i = 0; draft.status !== "converted" && i < 20; i++) {
      await new Promise((r) => setTimeout(r, 100))
      draft = await req("GET", "/drafts/seed_draft_1")
    }
    assert.equal(draft.status, "converted")
    assert.equal(draft.links.length, 3)
    assert.ok(draft.links.every((l: { nodeKind: string }) => l.nodeKind === "proposal"))
    const canvas: Canvas = await req("GET", "/canvas?space=" + ugc.id)
    const frame = canvas.frames.find((f) => f.title === "MD · " + draft.title)
    assert.ok(frame, "生成 MD 矩形框")
    assert.equal(
      canvas.nodes.filter((n) => n.canvasFrameId === frame.id).length,
      3,
    )
    await page.getByTestId("rf__node-" + frame.id).waitFor()
    assert.equal(await editor.inputValue(), "")
  })

  it("草稿转换保留手改预览、检查 50 条上限，延迟响应不会关闭另一篇草稿", async (t) => {
    const { page, req } = await workbench(t)
    const body = Array.from({ length: 51 }, (_, i) => "## 条目 " + i + "\n正文 " + i).join("\n")
    const second = await req("POST", "/drafts", { title: "第二篇草稿", bodyMd: body }, 201)
    await page.setViewportSize({ width: 1080, height: 900 })
    await page.goto("/board")
    await page.getByRole("heading", { name: "后厨看板" }).waitFor()
    await page.keyboard.press("Control+j")
    const pad = page.getByRole("complementary", { name: "草稿簿" })
    const first = await req("GET", "/drafts/seed_draft_1")
    const convert = pad.getByRole("button", { name: "转换为节点" })
    await convert.click()
    const dialog = page.getByRole("dialog", { name: "转换为节点" })
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const initialBox = await dialog.boundingBox()
    await dialog.getByRole("radio", { name: "需求", exact: true }).check()
    await dialog.getByLabel("第 1 条标题").fill("保留这次修改")
    await dialog.getByRole("checkbox", { name: /包含 引用案例/ }).click()
    const submit = dialog.getByRole("button", { name: "生成 1 个需求和 2 个子 Task" })
    await req("PATCH", "/drafts/" + first.id, {
      bodyMd: first.bodyMd + "\n另一位编辑者补充",
      expectedRevision: first.revision,
    })
    await submit.click()
    await dialog.getByRole("alert").waitFor()
    assert.deepEqual(await dialog.boundingBox(), initialBox)
    assert.equal(await dialog.getByLabel("第 1 条标题").inputValue(), "保留这次修改")
    assert.equal(await dialog.getByLabel("第 2 条标题").isDisabled(), true)
    await dialog.getByRole("button", { name: "载入最新版本" }).click()

    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let posted!: () => void
    const received = new Promise<void>((resolve) => {
      posted = resolve
    })
    await page.route("**/api/drafts/" + first.id + "/convert", async (route) => {
      const payload = route.request().postDataJSON()
      assert.equal(payload.expectedRevision, first.revision + 1)
      assert.deepEqual(
        payload.items.map((r: { title: string }) => r.title),
        ["保留这次修改", "长稿拆成系列"],
      )
      const response = await route.fetch()
      posted()
      await gate
      await route.fulfill({ response })
    })
    await submit.click()
    await received
    await dialog.getByRole("button", { name: "取消" }).click()
    await dialog.waitFor({ state: "hidden" })
    await pad.getByLabel("关闭草稿簿").click()
    await page.getByRole("navigation").getByRole("button", { name: "菜品设计台" }).click()
    await pick(page, "切换工作空间", "无项目")
    await page.getByRole("navigation").getByRole("button", { name: "后厨看板" }).click()
    await page.getByRole("navigation").getByLabel("草稿簿", { exact: true }).click()
    await pad.getByLabel("草稿标题").waitFor()
    assert.equal(await pad.getByLabel("草稿标题").inputValue(), second.title)
    await convert.click()
    await dialog.getByText("一次最多转换 50 条，请减少勾选。").waitFor()
    const finished = page.waitForResponse((r) => r.url().endsWith(first.id + "/convert"))
    release()
    await finished
    await page.waitForLoadState("networkidle")
    assert.equal(await dialog.getByText("草稿 · 第二篇草稿").isVisible(), true)
    assert.equal(new URL(page.url()).pathname, "/board")
    assert.equal(await dialog.getByRole("button", { name: "生成 51 个提案" }).isDisabled(), true)
    await dialog.getByRole("checkbox", { name: "包含 条目 0", exact: true }).click()
    assert.equal(await dialog.getByRole("button", { name: "生成 50 个提案" }).isEnabled(), true)
    assert.equal((await req("GET", "/drafts/" + second.id)).status, "active")
  })

  it("移动端 Sheet 上的设置、确认和转换弹窗逐层返回，且跨过 767/768px 不丢状态", async (t) => {
    const { page, req } = await workbench(t)
    const dup = await req(
      "POST",
      "/drafts",
      { title: "同名段落冲突", bodyMd: "## 重复\n正文甲\n\n## 重复\n正文乙" },
      201,
    )
    await page.setViewportSize({ width: 390, height: 650 })
    await page.goto("/canvas")
    await page.getByRole("button", { name: "打开工作台导航" }).click()
    const nav = page.getByRole("dialog", { name: "工作台导航" })
    await nav.getByRole("link", { name: "操作指南" }).waitFor()
    await chooseDockItem(page, "工作台设置", nav)
    const prefs = page.getByRole("dialog", { name: "工作台设置" })
    await prefs.getByRole("button", { name: "重载示例" }).click()
    await page.getByRole("alertdialog").waitFor()
    await page.keyboard.press("Escape")
    await page.getByRole("alertdialog").waitFor({ state: "hidden" })
    await page.keyboard.press("Escape")
    await prefs.waitFor({ state: "hidden" })
    await nav.getByLabel("草稿簿").click()
    const pad = page.getByRole("dialog", { name: "草稿簿" })
    await pad.getByRole("button", { name: "转换为节点" }).click()
    const dialog = page.getByRole("dialog", { name: "转换为节点" })
    const preview = dialog.getByRole("button", { name: /预览 ·/ })
    assert.equal(await preview.getAttribute("aria-expanded"), "false")
    await page.setViewportSize({ width: 390, height: 360 })
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const shortBox = (await dialog.boundingBox())!
    assert.equal(shortBox.height, 328)
    const cancel = (await dialog.getByRole("button", { name: "取消" }).boundingBox())!
    assert.ok(cancel.y >= shortBox.y && cancel.y + cancel.height <= shortBox.y + shortBox.height)
    await page.setViewportSize({ width: 390, height: 650 })
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    await pad.getByRole("button", { name: "转换为节点" }).waitFor()
    await page.keyboard.press("Escape")
    await pad.waitFor({ state: "hidden" })

    // 768px ↔ 767px 跨越断点时，设置+确认与转换表单均保持状态不消失
    await page.setViewportSize({ width: 768, height: 800 })
    await chooseDockItem(page, "工作台设置")
    await prefs.getByRole("button", { name: "清空示例" }).click()
    await page.getByRole("alertdialog").waitFor()
    await page.setViewportSize({ width: 767, height: 800 })
    assert.equal(await page.getByRole("alertdialog").isVisible(), true)
    assert.equal(await page.locator('[data-slot="dialog-content"]').isVisible(), true)
    await page.keyboard.press("Escape")
    await page.getByRole("alertdialog").waitFor({ state: "hidden" })
    assert.equal(await prefs.isVisible(), true)
    await page.keyboard.press("Escape")
    await prefs.waitFor({ state: "hidden" })

    await page.setViewportSize({ width: 768, height: 800 })
    await page.keyboard.press("Control+j")
    await page.getByLabel("关闭草稿簿").click()
    await pick(page, "切换工作空间", "无项目")
    await page.getByRole("navigation").getByLabel("草稿簿", { exact: true }).click()
    await page.getByRole("complementary", { name: "草稿簿" }).getByRole("button", { name: "转换为节点" }).click()
    await dialog.getByRole("radio", { name: "需求", exact: true }).check()
    await dialog.getByLabel("第 1 条标题").fill("甲的手改标题")
    await dialog.getByRole("checkbox", { name: "包含 重复", exact: true }).click()
    await page.setViewportSize({ width: 767, height: 800 })
    assert.equal(await dialog.getByRole("radio", { name: "需求", exact: true }).isChecked(), true)
    assert.equal(await dialog.getByLabel("第 1 条标题").inputValue(), "甲的手改标题")
    await page.setViewportSize({ width: 768, height: 800 })
    assert.equal(await dialog.getByLabel("第 1 条标题").inputValue(), "甲的手改标题")

    // 409 冲突后同名段落调换顺序，手改标题和勾选仍绑定到原正文甲
    await req("PATCH", "/drafts/" + dup.id, {
      bodyMd: "## 重复\n正文乙\n\n## 重复\n正文甲",
      expectedRevision: dup.revision,
    })
    let sentItems: { title: string; bodyMd: string }[] = []
    await page.route("**/api/drafts/" + dup.id + "/convert", async (route) => {
      sentItems = route.request().postDataJSON().items
      await route.continue()
    })
    await dialog.getByRole("button", { name: "生成 1 个需求和 1 个子 Task" }).click()
    await dialog.getByRole("alert").waitFor()
    await dialog.getByRole("button", { name: "载入最新版本" }).click()
    await dialog.getByRole("button", { name: "生成 1 个需求和 1 个子 Task" }).click()
    await dialog.waitFor({ state: "hidden" })
    assert.deepEqual(sentItems, [{ title: "甲的手改标题", bodyMd: "正文甲" }])
  })

  it("单页草稿随空间切换，各尺寸保留装订纸和铅笔光标", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left" })
    const first = await req("GET", "/drafts/seed_draft_1")
    await req("POST", "/drafts", { title: "另一个项目的草稿" }, 201)
    await page.goto("/board")
    await page.locator(".header-art").waitFor()
    await page.keyboard.press("Control+j")
    const editor = page.getByLabel("草稿正文")
    await editor.waitFor()
    assert.equal(await page.getByLabel("草稿标题").inputValue(), first.title)
    for (const width of [1080, 800, 768, 767, 390, 768]) {
      await page.setViewportSize({ width, height: 900 })
      const notebook = page.getByRole(width < 768 ? "dialog" : "complementary", { name: "草稿簿" })
      await notebook.getByLabel("草稿正文").waitFor()
      assert.equal(await notebook.getByLabel("收起面板并显示导航").count(), width < 768 ? 0 : 1)
      if (width < 768) {
        const sheet = page.getByRole("dialog", { name: "草稿簿" })
        const rect = (await sheet.boundingBox())!
        assert.ok(Math.abs(rect.height - 900 * .88) <= 1)
        assert.ok((await editor.boundingBox())!.y >= rect.y)
      }
      const binding = await notebook.locator(".notebook-binding:visible").evaluate((svg: SVGSVGElement) => {
        const rect = svg.getBoundingClientRect(), paper = svg.parentElement!.getBoundingClientRect()
        const wire = svg.querySelector("path")!, hole = svg.querySelector("pattern rect")!
        const wireTop = rect.top + wire.getBBox().y - Number(wire.getAttribute("stroke-width")) / 2
        return { width: rect.width, center: (rect.left + rect.right - paper.left - paper.right) / 2,
          wireTop, paperTop: paper.top, holeTop: rect.top + Number(hole.getAttribute("y")),
          withinSvg: wireTop > rect.top, overflow: getComputedStyle(svg.parentElement!).overflow }
      })
      assert.ok(binding.width >= 23.99 && Math.abs(binding.width / 24 - Math.round(binding.width / 24)) < 0.001, JSON.stringify({ width, binding }))
      assert.ok(Math.abs(binding.center) <= 1)
      assert.equal(binding.overflow, "visible")
      assert.ok(binding.withinSvg && binding.wireTop < binding.paperTop && binding.holeTop > binding.paperTop)
      assert.match(await editor.evaluate((el) => getComputedStyle(el).cursor), /pencil.*2 30, text/)
      const paper = notebook.locator(".notebook-paper")
      assert.match(await paper.evaluate((el) => getComputedStyle(el).cursor), /pencil.*2 30, auto/)
      assert.equal(await paper.getByRole("button", { name: "关闭草稿簿" }).isVisible(), true)
      assert.equal(await paper.getByRole("button", { name: "转换为节点" }).isVisible(), true)
      assert.equal(await notebook.locator('[data-slot="frame-panel-header"], [data-slot="frame-panel-footer"]').count(), 0)
      assert.equal(await page.getByLabel("选择草稿").count(), 0)
    }
    await page.getByLabel("关闭草稿簿").click()
    await page.getByRole("navigation").getByRole("button", { name: "菜品设计台" }).click()
    await pick(page, "切换工作空间", "无项目")
    await page.getByRole("navigation").getByRole("button", { name: "后厨看板" }).click()
    await page.getByRole("navigation").getByLabel("草稿簿", { exact: true }).click()
    assert.equal(await page.getByLabel("草稿标题").inputValue(), "另一个项目的草稿")
  })

  it("草稿纸在载入和失败时可关闭，失去转换目标后窄屏 Esc 能关闭草稿纸", async (t) => {
    const { page, req } = await workbench(t)
    await page.addInitScript(() => localStorage.setItem("remy.space", "none"))
    const gate = Promise.withResolvers<void>()
    let failRead = true
    let failCreate = true
    await page.route("**/api/drafts?status=all", async (route) => {
      await gate.promise
      if (failRead) return route.fulfill({ status: 503, json: { error: { code: "busy", message: "读取稍后再试" } } })
      await route.fulfill({ json: [] })
    })
    await page.route("**/api/drafts", async (route) => {
      if (failCreate && route.request().method() === "POST") {
        return route.fulfill({ status: 503, json: { error: { code: "busy", message: "建页稍后再试" } } })
      }
      await route.continue()
    })
    await page.setViewportSize({ width: 390, height: 850 })
    await page.goto("/board")
    await page.getByRole("heading", { name: "后厨看板", exact: true }).waitFor()
    await page.keyboard.press("Control+j")
    const close = page.getByRole("button", { name: "关闭草稿簿" })
    const convert = page.getByRole("button", { name: "转换为节点", exact: true })
    const checkWidths = async (message?: string) => {
      for (const width of [390, 767, 768]) {
        await page.setViewportSize({ width, height: 850 })
        const paper = page.getByRole(width < 768 ? "dialog" : "complementary", { name: "草稿簿" })
        const closeButton = paper.getByRole("button", { name: "关闭草稿簿" })
        await closeButton.waitFor()
        if (message) await paper.getByText(message).waitFor()
        assert.ok(await closeButton.isEnabled())
        assert.ok(await paper.getByRole("button", { name: "转换为节点" }).isDisabled())
      }
    }
    await checkWidths()
    gate.resolve()
    await checkWidths("读取稍后再试")
    failRead = false
    await page.getByRole("button", { name: "重试" }).click()
    await checkWidths("建页稍后再试")
    failCreate = false
    const created = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/drafts") && r.ok())
    await page.getByRole("button", { name: "重试" }).click()
    const draft = await (await created).json()
    await page.setViewportSize({ width: 390, height: 850 })
    const body = page.getByLabel("草稿正文")
    const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/drafts/" + draft.id) && r.ok())
    const longText = "长正文\n".repeat(600)
    await body.fill(longText)
    await body.evaluate((el) => { el.scrollTop = el.scrollHeight })
    const footer = (await convert.boundingBox())!
    assert.ok(footer.y + footer.height <= 850)
    await body.press("Control+s")
    await saved
    await convert.click()
    const dialog = page.locator('[data-slot="dialog-content"]')
    await dialog.waitFor()
    await req("DELETE", "/drafts/" + draft.id)
    await page.evaluate(() => window.dispatchEvent(new Event("online")))
    await dialog.waitFor({ state: "hidden" })
    await page.keyboard.press("Escape")
    await close.waitFor({ state: "hidden" })
  })

  it("清空示例后的首次开簿自动在无项目空间建稿", async (t) => {
    const { page, req } = await workbench(t)
    const draft = await req("GET", "/drafts/seed_draft_1")
    await page.goto("/board")
    await page.locator(".header-art").waitFor()
    await page.keyboard.press("Control+j")
    await page.getByRole("button", { name: "关闭草稿簿" }).click()
    await chooseDockItem(page, "工作台设置")
    await page.getByRole("dialog").getByRole("button", { name: "清空示例" }).click()
    await page.getByRole("alertdialog").getByRole("button", { name: "清空示例" }).click()
    await page.getByRole("dialog").waitFor({ state: "hidden" })
    const created = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/drafts"))
    await page.keyboard.press("Control+j")
    const response = await created
    assert.equal(response.status(), 201)
    assert.equal((await response.json()).projectId, null)
    await page.getByLabel("草稿标题").waitFor()
  })

  it("远端删除后刷新，仍可从编辑区一键另存本机正文", async (t) => {
    const { page, req } = await workbench(t)
    await page.goto("/board")
    await page.locator(".header-art").waitFor()
    await page.keyboard.press("Control+j")
    const editor = page.getByLabel("草稿正文")
    await editor.fill("另存这句")
    await req("DELETE", "/drafts/seed_draft_1", {})
    await editor.press("Control+s")
    const recover = page.getByRole("button", { name: "另存为新草稿" })
    await recover.waitFor()
    await page.reload()
    await page.locator(".header-art").waitFor()
    await page.keyboard.press("Control+j")
    await recover.waitFor()
    assert.equal(await editor.inputValue(), "另存这句")
    const saved = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/drafts"))
    await recover.click()
    const restored = await (await saved).json()
    assert.notEqual(restored.id, "seed_draft_1")
    assert.equal(restored.bodyMd, "另存这句")
    await recover.waitFor({ state: "detached" })
    assert.equal(await editor.inputValue(), "另存这句")
  })

  it("转换回包丢失先读取原稿，已提交的节点只生成一次且源项目换新页", async (t) => {
    const { page, req } = await workbench(t)
    const draft = await req("GET", "/drafts/seed_draft_1")
    await page.goto("/board")
    await page.getByRole("heading", { name: "后厨看板" }).waitFor()
    await page.keyboard.press("Control+j")
    await page.getByRole("button", { name: "转换为节点" }).click()
    const calls: string[] = []
    page.on("request", (r) => { if (r.url().includes("/api/drafts/")) calls.push(r.method() + " " + new URL(r.url()).pathname) })
    await page.route("**/drafts/" + draft.id + "/convert", async (route) => {
      const saved = await route.fetch()
      assert.equal(saved.status(), 201)
      await route.abort("failed")
    })
    await page.getByRole("button", { name: "生成 3 个提案" }).click()
    await page.getByRole("dialog", { name: "转换为节点" }).waitFor({ state: "hidden" })
    assert.equal(await page.getByLabel("草稿正文").inputValue(), "")
    assert.deepEqual(calls, ["POST /api/drafts/" + draft.id + "/convert", "GET /api/drafts/" + draft.id])
    assert.equal((await req("GET", "/drafts/" + draft.id)).links.length, 3)
  })

  async function openNotebook(page: Page) {
    await page.goto("/board")
    await page.getByRole("heading", { name: "后厨看板" }).waitFor()
    await page.keyboard.press("Control+j")
    await page.getByLabel("草稿正文").waitFor()
  }

  it("转换已提交但回包和核对均断开，重试与刷新都只保留三个节点", async (t) => {
    const { page, req } = await workbench(t)
    await page.goto("/canvas")
    await page.getByRole("heading", { name: "菜品设计台" }).waitFor()
    await page.keyboard.press("Control+j")
    await page.getByLabel("草稿正文").waitFor()
    await page.getByRole("button", { name: "转换为节点" }).click()
    const path = "/drafts/seed_draft_1"
    let posts = 0
    await page.route("**" + path + "/convert", async (route) => {
      posts++
      assert.equal((await route.fetch()).status(), 201)
      await route.abort()
    })
    await page.route("**" + path, (route) => route.abort(), { times: 1 })
    const dialog = page.getByRole("dialog", { name: "转换为节点" })
    await dialog.getByRole("button", { name: "生成 3 个提案" }).click()
    await dialog.getByRole("button", { name: "核对转换结果" }).click()
    await dialog.getByText(/此草稿已转换/).waitFor()
    assert.equal(await dialog.getByRole("button", { name: "生成 3 个提案" }).isDisabled(), true)
    await dialog.getByRole("button", { name: "取消" }).click()
    await dialog.waitFor({ state: "hidden" })
    // 关闭弹窗后无需整页刷新，当前菜品设计台立即出现新生成的 3 个节点
    await page.getByRole("button", { name: "关闭草稿簿" }).click()
    const createdIds = (await req("GET", path)).links.map((l: { id: string }) => l.id)
    assert.equal(createdIds.length, 3)
    for (const id of createdIds) await page.getByTestId("rf__node-" + id).waitFor()
    await page.reload()
    await page.getByRole("heading", { name: "菜品设计台" }).waitFor()
    await page.keyboard.press("Control+j")
    assert.equal(await page.getByLabel("草稿正文").inputValue(), "")
    assert.equal(posts, 1)
    assert.equal((await req("GET", path)).links.length, 3)
  })

  it("另一标签页先完成转换，本页收到 409 后仍可查看手改预览", async (t) => {
    const { page, req } = await workbench(t)
    const other = await page.context().newPage()
    for (const tab of [page, other]) {
      await openNotebook(tab)
      await tab.getByRole("button", { name: "转换为节点" }).click()
    }
    const dialog = page.getByRole("dialog", { name: "转换为节点" })
    await dialog.getByLabel("第 1 条标题").fill("本页手改的预览")
    const arrived = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    await page.route("**/drafts/seed_draft_1/convert", async (route) => {
      arrived.resolve()
      await release.promise
      await route.continue()
    })
    const submit = dialog.getByRole("button", { name: "生成 3 个提案" })
    await submit.click()
    await arrived.promise
    const conflict = page.waitForResponse((r) => r.url().endsWith("/convert") && r.status() === 409)
    try {
      await other.getByRole("button", { name: "生成 3 个提案" }).click()
      await other.getByRole("dialog", { name: "转换为节点" }).waitFor({ state: "hidden" })
    } finally { release.resolve() }
    await conflict
    await dialog.getByText(/另一处已转换此草稿/).waitFor()
    assert.equal(await dialog.getByLabel("第 1 条标题").inputValue(), "本页手改的预览")
    assert.equal(await submit.isDisabled(), true)
    assert.equal((await req("GET", "/drafts/seed_draft_1")).links.length, 3)
  })

  it("另一标签页转换后刷新，可在新空白页恢复尚未上传的正文", async (t) => {
    const { page, req } = await workbench(t)
    const other = await page.context().newPage()
    await openNotebook(other)
    await other.getByRole("button", { name: "转换为节点" }).click()
    await openNotebook(page)
    await page.route("**/drafts/seed_draft_1", (route) =>
      route.request().method() === "PATCH" ? route.abort() : route.continue())
    await page.getByLabel("草稿正文").fill("仍在这个标签页的正文")
    await other.getByRole("button", { name: "生成 3 个提案" }).click()
    await other.getByRole("dialog", { name: "转换为节点" }).waitFor({ state: "hidden" })
    await page.reload()
    await page.getByRole("heading", { name: "后厨看板" }).waitFor()
    await page.keyboard.press("Control+j")
    await page.getByText("发现未同步草稿正文").waitFor()
    assert.equal(await page.getByLabel("草稿正文").inputValue(), "")
    const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().includes("/drafts/") && r.ok())
    await page.getByRole("button", { name: "恢复到当前页" }).click()
    assert.equal(await page.getByLabel("草稿正文").inputValue(), "仍在这个标签页的正文")
    const restored = await (await saved).json()
    assert.notEqual(restored.id, "seed_draft_1")
    assert.equal((await req("GET", "/drafts/" + restored.id)).bodyMd, "仍在这个标签页的正文")
    assert.equal((await req("GET", "/drafts/seed_draft_1")).links.length, 3)
  })

  it("两个标签页离线同时开簿，联网后只上传一篇共享空白稿", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "离线共享" }, 201)
    const context = page.context()
    const other = await context.newPage()
    const tabs = [page, other]
    await Promise.all(tabs.map(openNotebook))
    await Promise.all(tabs.map(async (tab) => {
      await tab.getByLabel("关闭草稿簿").click()
      await tab.getByRole("navigation").getByRole("button", { name: "菜品设计台" }).click()
      await pick(tab, "切换工作空间", project.name)
      await tab.getByRole("navigation").getByRole("button", { name: "后厨看板" }).click()
      await tab.waitForLoadState("networkidle")
    }))
    await context.setOffline(true)
    await Promise.all(tabs.map(async (tab) => {
      await tab.keyboard.press("Control+j")
      await tab.getByLabel("草稿正文").waitFor()
    }))
    const key = "remy.scratchpad.page." + project.id
    const local = await page.evaluate((key) => localStorage.getItem(key), key)
    assert.match(local!, /^local_/)
    await other.getByLabel("草稿正文").fill("只上传这一篇")
    const posted: string[] = []
    context.on("response", (response) => {
      if (response.ok() && response.url().endsWith("/api/drafts") && response.request().method() === "POST")
        posted.push(response.request().postDataJSON().bodyMd)
    })
    await context.setOffline(false)
    await Promise.all(tabs.map(async (tab) => {
      await tab.waitForFunction((key) => !localStorage.getItem(key)?.startsWith("local_"), key)
      await tab.waitForLoadState("networkidle")
      assert.equal(await tab.getByLabel("草稿正文").inputValue(), "只上传这一篇")
    }))
    assert.deepEqual(posted, ["只上传这一篇"])
    const drafts = await req("GET", "/drafts?status=active")
    assert.equal(drafts.filter((d: { projectId: string }) => d.projectId === project.id).length, 1)
  })

  it("已有草稿断网编辑后，恢复联网自动核对版本并补存", async (t) => {
    const { page, req } = await workbench(t)
    await openNotebook(page)
    await page.context().setOffline(true)
    const path = "/drafts/seed_draft_1"
    const failed = page.waitForEvent("requestfailed", (r) => r.url().endsWith(path) && r.method() === "PATCH")
    await page.getByLabel("草稿正文").fill("断网时修改已有草稿")
    await failed
    assert.notEqual((await req("GET", path)).bodyMd, "断网时修改已有草稿")
    const list = page.waitForResponse((r) => r.url().endsWith("/drafts?status=all") && r.ok())
    const saved = page.waitForResponse((r) => r.url().endsWith(path) && r.request().method() === "PATCH" && r.ok())
    await page.context().setOffline(false)
    await Promise.all([list, saved])
    assert.equal((await req("GET", path)).bodyMd, "断网时修改已有草稿")
  })

  it("跨项目转换的结果在重新载入后定位到目标节点", async (t) => {
    const { page, req } = await workbench(t)
    const draft = await req("GET", "/drafts/seed_draft_1")
    const target = await req("POST", "/projects", { name: "成品空间" }, 201)
    await page.goto("/board")
    await page.getByRole("heading", { name: "后厨看板" }).waitFor()
    await page.keyboard.press("Control+j")
    const pad = page.getByRole("complementary", { name: "草稿簿" })
    await pad.getByRole("button", { name: "转换为节点" }).click()
    await pick(page, "转换目标工作空间", target.name)
    const dialog = page.getByRole("dialog", { name: "转换为节点" })
    await dialog.getByRole("button", { name: "生成 3 个提案" }).click()
    await dialog.waitFor({ state: "hidden" })
    const saved = await req("GET", "/drafts/" + draft.id)
    assert.equal(saved.status, "converted")
    const pages = await req("GET", "/drafts?status=active")
    assert.ok(pages.some((p: { projectId: string; bodyMd: string }) => p.projectId === draft.projectId && !p.bodyMd))
    await page.reload()
    const node = page.getByTestId("rf__node-" + saved.links[0].id)
    await node.waitFor()
    await page.waitForFunction((id) => {
      const rect = document.querySelector(`[data-testid="rf__node-${id}"]`)?.getBoundingClientRect()
      return rect && rect.x >= 0 && rect.right <= innerWidth && rect.y >= 0 && rect.bottom <= innerHeight
    }, saved.links[0].id)
    assert.equal(await page.evaluate(() => localStorage.getItem("remy.space")), target.id)
  })

  it("画布选择普通边、缩放阈值、拖动门控、归档请求与蒸汽清理", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "厨房事件" }, 201)
    const makeAt = (title: string, x: number) => req("POST", "/nodes", {
      title, x, y: 220, projectId: project.id, nodeKind: "note",
    }, 201)
    const source = await makeAt("盐", 170), target = await makeAt("胡椒", 780)
    const edge = await req("POST", "/edges", { sourceNodeId: source.id, targetNodeId: target.id }, 201)
    for (const zoom of [.59, .6]) {
      await page.goto("/board")
      await page.evaluate(({ id, zoom }) => {
        localStorage.setItem("remy.space", id)
        localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 70, y: 80, zoom }))
      }, { id: project.id, zoom })
      await page.goto("/canvas")
      await page.getByTestId("rf__node-" + target.id).waitFor()
      await page.waitForFunction((on) => document.querySelector("[data-fx-enabled]")?.getAttribute("data-fx-enabled") === String(on), zoom >= .6)
    }
    const tile = page.getByTestId("rf__node-" + target.id)
    const connection = page.getByTestId("rf__edge-" + edge.id)
    const midpoint = await connection.locator(".react-flow__edge-path").evaluate((el: SVGPathElement) => {
      const point = el.getPointAtLength(el.getTotalLength() / 2).matrixTransform(el.getScreenCTM()!)
      return [point.x, point.y] as const
    })
    await page.mouse.click(...midpoint)
    await connection.locator(".kitchen-edge-flow").waitFor({ state: "attached" })
    assert.equal(await connection.locator(".kitchen-edge-flow").evaluate((p) => getComputedStyle(p).animationName), "flowing-edge")
    const box = (await tile.boundingBox())!
    await page.mouse.move(box.x + 40, box.y + 24)
    await page.mouse.down()
    await page.mouse.move(box.x + 70, box.y + 27, { steps: 4 })
    await page.locator('[data-fx-enabled="false"]').waitFor()
    await page.mouse.up()
    await page.locator('[data-fx-enabled="true"]').waitFor()
    await connection.locator(".kitchen-edge-flow").waitFor({ state: "detached" })
    await tile.click()
    await page.locator(".selection-tray").getByRole("button", { name: "归档", exact: true }).click()
    const confirm = page.getByRole("alertdialog")
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    await page.route("**/api/nodes/" + target.id, async (route) => {
      if (route.request().method() !== "DELETE") return route.continue()
      const response = await route.fetch()
      await gate
      await route.fulfill({ response })
    })
    const sent = page.waitForRequest((r) => r.method() === "DELETE" && r.url().endsWith(target.id))
    await confirm.getByRole("button", { name: "归档", exact: true }).click()
    await sent
    assert.equal(await page.locator(".canvas-burst.steam").count(), 0)
    release()
    const steam = page.locator(".canvas-burst.steam")
    await steam.waitFor({ state: "attached" })
    assert.equal(await steam.evaluate((el) => getComputedStyle(el).animationDuration), "0.2s")
    await steam.waitFor({ state: "detached", timeout: 1000 })
    await tile.waitFor({ state: "detached" })
  })

  it("连线成功在目标手柄撒三粒调料，复制只给返回的新节点播放一次入场", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "动画位置" }, 201)
    const add = (title: string, x: number, y: number) => req("POST", "/nodes", {
      nodeKind: "note", title, x, y, projectId: project.id,
    }, 201)
    const a = await add("原稿", 150, 240), b = await add("成品", 670, 310)
    const extra = await add("副稿", 720, 530)
    await page.goto("/board")
    await page.evaluate((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: 1 }))
    }, project.id)
    await page.goto("/canvas")
    const first = page.getByTestId("rf__node-" + a.id)
    const second = page.getByTestId("rf__node-" + b.id)
    await first.waitFor()
    await page.locator('[data-fx-enabled="true"]').waitFor()
    assert.equal(await page.locator(".plop").count(), 0)
    await page.evaluate(() => {
      const events: { name: string; id?: string; x?: number; y?: number; particles?: number }[] = []
      Object.assign(window, { kitchenAnimations: events })
      document.addEventListener("animationstart", (e) => {
        const el = e.target as Element
        if (e.animationName === "node-plop") events.push({ name: e.animationName, id: el.closest<HTMLElement>(".react-flow__node")?.dataset.id })
        if (e.animationName === "seasoning") {
          const svg = el as SVGSVGElement
          const rect = svg.closest("section")!.getBoundingClientRect()
          events.push({ name: e.animationName, x: rect.left + parseFloat(svg.style.left),
            y: rect.top + parseFloat(svg.style.top), particles: svg.querySelectorAll("use").length })
        }
      })
    })
    const handle = second.locator(".react-flow__handle[data-handleid=left]")
    const box = (await handle.boundingBox())!
    const sourceHandle = first.locator(".react-flow__handle[data-handleid=right]")
    await sourceHandle.click()
    await page.locator('[data-fx-enabled="false"]').waitFor()
    await page.locator(".react-flow__pane").click({ position: { x: 400, y: 550 } })
    await page.locator('[data-fx-enabled="true"]').waitFor()
    await sourceHandle.click()
    await page.locator('[data-fx-enabled="false"]').waitFor()
    await handle.click()
    await page.locator('[data-fx-enabled="true"]').waitFor()
    await page.waitForFunction(() => (window as any).kitchenAnimations.some((e: any) => e.name === "seasoning"))
    const [burst] = await page.evaluate(() => (window as any).kitchenAnimations)
    assert.equal(burst.particles, 3)
    assert.ok(Math.abs(burst.x - box.x - box.width / 2) < 1 && Math.abs(burst.y - box.y - box.height / 2) < 1)
    await page.locator(".canvas-burst").waitFor({ state: "detached" })
    const extraNode = page.getByTestId("rf__node-" + extra.id)
    await sourceHandle.dragTo(extraNode.locator(".react-flow__handle[data-handleid=left]"))
    await page.waitForFunction(() => (window as any).kitchenAnimations.filter((e: any) => e.name === "seasoning").length === 2)
    await first.click()
    const returned = page.waitForResponse((r) => r.url().endsWith(a.id + "/duplicate") && r.ok())
    await page.locator(".selection-tray").getByRole("button", { name: "复制" }).click()
    const created = await (await returned).json()
    await page.waitForFunction((id) => (window as any).kitchenAnimations.some((e: any) => e.id === id), created.id)
    await page.locator(".plop").waitFor({ state: "detached" })
    assert.deepEqual(await page.evaluate(() => (window as any).kitchenAnimations.filter((e: any) => e.name === "node-plop")), [
      { name: "node-plop", id: created.id },
    ])
  })

  it("拖调卡旁详情和看板抽屉，正文保留焦点，工具栏和泳道随宽度避让", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left", navCollapsed: true })
    const project = await req("POST", "/projects", { name: "调整详情" }, 201)
    const task = await req("POST", "/nodes", {
      projectId: project.id, nodeKind: "task", title: "调整窗口", x: 330, y: 220,
    }, 201)
    const drag = async (handle: Locator, dx: number, dy: number) => {
      await handle.hover({ trial: true })
      const box = (await handle.boundingBox())!
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + dx, y + dy, { steps: 8 })
      await page.mouse.up()
    }
    await openCanvasAtActualSize(page, project.id)
    await page.getByTestId("rf__node-" + task.id).dblclick()
    const popup = page.locator(".canvas-inspector")
    const body = page.getByLabel("Markdown 正文")
    await body.fill("拖动窗口保留选区")
    await body.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(1, 4))
    const corner = popup.getByRole("separator", { name: "调整详情大小" })
    await drag(corner, 80, 50)
    const resized = (await popup.boundingBox())!
    assert.equal(resized.width, 600)
    assert.equal(resized.height, 670)
    assert.deepEqual(await body.evaluate((el: HTMLTextAreaElement) =>
      [el === document.activeElement, el.selectionStart, el.selectionEnd]), [true, 1, 4])
    const tools = page.getByRole("toolbar", { name: "详情操作" })
    const bar = (await tools.boundingBox())!
    assert.ok(bar.x >= resized.x + resized.width && bar.x + bar.width <= 1600)
    await corner.press("ArrowUp")
    assert.equal((await popup.boundingBox())!.height, 660)
    await popup.getByRole("button", { name: "关闭详情" }).click()
    await popup.waitFor({ state: "detached" })
    await page.goto("/board")
    const board = page.locator("[data-board-scroll]")
    await board.getByRole("button", { name: task.title, exact: true }).click()
    const drawer = page.locator("aside.inspector")
    const edge = drawer.getByRole("separator", { name: "调整详情宽度" })
    await body.focus()
    assert.equal((await drawer.boundingBox())!.width, 560)
    const initialWidth = (await board.boundingBox())!.width
    await drag(edge, -90, 0)
    assert.equal((await drawer.boundingBox())!.width, 650)
    assert.equal((await board.boundingBox())!.width, initialWidth - 90)
    const laneBox = (await board.boundingBox())!
    assert.ok(laneBox.x + laneBox.width <= (await tools.boundingBox())!.x)
    assert.ok(await body.evaluate((el) => el === document.activeElement))
    await page.setViewportSize({ width: 390, height: 800 })
    await edge.waitFor({ state: "detached" })
    assert.equal((await drawer.boundingBox())!.width, 366)
    assert.equal(await tools.getAttribute("aria-orientation"), "horizontal")
  })

  it("768px 展开左侧导航，中间卡片用可书写的抽屉，放宽后恢复卡旁详情", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left", navCollapsed: false })
    const project = await req("POST", "/projects", { name: "中等宽度" }, 201)
    const card = await req("POST", "/nodes", {
      projectId: project.id, nodeKind: "note", title: "中间卡片", x: 350, y: 240,
    }, 201)
    await page.setViewportSize({ width: 768, height: 900 })
    await openCanvasAtActualSize(page, project.id)
    const tile = page.getByTestId("rf__node-" + card.id)
    const edit = tile.getByRole("button", { name: "编辑", exact: true })
    await edit.waitFor()
    assert.equal((await tile.boundingBox())!.x, 350)
    assert.ok((await page.locator("nav.workbench-dock").boundingBox())!.width > 250)
    await edit.click()
    const drawer = page.locator("aside.inspector")
    const body = drawer.getByLabel("Markdown 正文")
    await body.fill("跨尺寸保留正文")
    for (const element of [drawer, body]) {
      const box = (await element.boundingBox())!
      assert.ok(box.width >= 300 && box.x >= 0 && box.x + box.width <= 768, JSON.stringify(box))
    }
    assert.equal(await page.locator(".canvas-inspector").count(), 0)
    await page.setViewportSize({ width: 1600, height: 900 })
    const popup = page.locator(".canvas-inspector")
    assert.equal(await popup.getByLabel("Markdown 正文").inputValue(), "跨尺寸保留正文")
    await drawer.waitFor({ state: "detached" })
    assert.equal((await popup.boundingBox())!.width, 520)
  })

  it("连续点击两张卡的编辑后 Esc 回到第二个按钮，方向键不移动卡片或写布局", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "换卡焦点" }, 201)
    const create = (nodeKind: string, title: string, y: number) => req("POST", "/nodes", {
      projectId: project.id, nodeKind, title, x: 350, y,
    }, 201)
    const a = await create("note", "第一张", 220)
    const b = await create("requirement", "第二张", 540)
    const child = await req("POST", "/requirements/" + b.id + "/tasks", { title: "关联子项" }, 201)
    await openCanvasAtActualSize(page, project.id)
    const second = page.getByTestId("rf__node-" + b.id)
    const edit = second.getByRole("button", { name: "编辑", exact: true })
    const popup = page.locator(".canvas-inspector")
    const title = popup.getByRole("textbox", { name: "标题", exact: true })
    await page.getByTestId("rf__node-" + a.id).getByRole("button", { name: "编辑", exact: true }).click()
    assert.equal(await title.inputValue(), a.title)
    await edit.click()
    assert.equal(await title.inputValue(), b.title)
    await page.keyboard.press("Escape")
    await popup.waitFor({ state: "detached" })
    assert.ok(await edit.evaluate((el) => el === document.activeElement))

    const writes: string[] = []
    page.on("request", (r) => {
      if (r.url().endsWith("/canvas/layout") && r.method() !== "GET") writes.push(r.method())
    })
    const before = (await second.boundingBox())!
    await page.keyboard.press("ArrowRight")
    await page.waitForTimeout(300) // Keyboard layout saves are debounced for 180ms.
    assert.equal((await second.boundingBox())!.x, before.x)
    assert.equal((await req("GET", "/nodes/" + b.id)).node.x, b.x)
    assert.deepEqual(writes, [])

    await edit.click()
    await popup.getByRole("button", { name: "来源与子 Task" }).click()
    await page.locator(".detail-subpanel").getByRole("button", { name: /关联子项/ }).click()
    assert.equal(await title.inputValue(), child.title)
    await page.keyboard.press("Escape")
    await popup.waitFor({ state: "detached" })
    assert.ok(await edit.evaluate((el) => el === document.activeElement))
  })

  it("连续新建卡片时，后一张会避开两行标题需求的底部编辑按钮", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "稿件发布" }, 201)
    await openCanvasAtActualSize(page, project.id)
    const create = async (kind: string, title: string) => {
      await page.getByRole("group", { name: "画布创建工具" }).getByRole("button", { name: "新建" }).click()
      await page.getByRole("menuitem", { name: kind, exact: true }).click()
      const dialog = page.getByRole("dialog", { name: "新建" + kind })
      await dialog.getByRole("textbox").fill(title)
      await dialog.getByRole("button", { name: "创建", exact: true }).click()
      const inspector = page.locator(".canvas-inspector, aside.inspector")
      await inspector.getByRole("button", { name: "关闭详情" }).click()
      await inspector.waitFor({ state: "detached" })
      return page.locator(".flow-tile").filter({ hasText: title })
    }
    const title = "按创作要求筛选参考素材并核对引用来源与图片使用范围"
    const requirement = await create("需求", title)
    const note = await create("便签", "发布前复核")
    const first = (await requirement.boundingBox())!
    const second = (await note.boundingBox())!
    assert.ok(second.y >= first.y + first.height)
    await requirement.getByRole("button", { name: "编辑", exact: true }).click()
    assert.equal(await page.getByRole("textbox", { name: "标题", exact: true }).inputValue(), title)
  })

  it("草稿树形转换生成的长内容 Task 在实际画布上互不重叠且全部在框内", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "长卡片排布" }, 201)
    const draft = await req("POST", "/drafts", { title: "需求拆解", bodyMd: "保留全文" }, 201)
    const result = await req("POST", "/drafts/" + draft.id + "/convert", {
      expectedRevision: 1, projectId: project.id, nodeKind: "requirement", mode: "tree", wrapInFrame: true,
      items: [1, 2, 3].map((i) => ({
        title: i + " · " + "逐项核对计划与验收条件".repeat(5),
        bodyMd: "核对资料来源并记录需要进一步确认的问题。".repeat(6),
      })),
    }, 201)
    await openCanvasAtActualSize(page, project.id)
    const frame = (await page.getByTestId("rf__node-" + result.frameId).boundingBox())!
    const boxes = []
    for (const card of result.created) {
      const face = page.getByTestId("rf__node-" + card.id).locator(".flow-face")
      const box = (await face.boundingBox())!
      assert.equal(box.width, 288)
      if (card.nodeKind === "task") assert.ok(box.height > 72 && box.height <= 82, JSON.stringify(box))
      assert.ok(box.x >= frame.x && box.y >= frame.y &&
        box.x + box.width <= frame.x + frame.width && box.y + box.height <= frame.y + frame.height)
      for (const previous of boxes)
        assert.ok(previous.x + previous.width <= box.x || box.x + box.width <= previous.x ||
          previous.y + previous.height <= box.y || box.y + box.height <= previous.y, JSON.stringify({ previous, box }))
      boxes.push(box)
    }
    assert.equal(boxes.length, 4)
  })

  it("五类卡片都从行内操作编辑，需求保留子 Task 进度", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left", navCollapsed: true })
    const project = await req("POST", "/projects", { name: "卡片编辑" }, 201)
    const kinds = ["idea", "proposal", "requirement", "task", "note"] as const
    const cards = await Promise.all(kinds.map((nodeKind, i) => req("POST", "/nodes", {
      nodeKind, title: nodeKind, projectId: project.id, x: i % 2 ? 1050 : 330, y: 180 + Math.floor(i / 2) * 210,
    }, 201)))
    await openCanvasAtActualSize(page, project.id)
    const popup = page.locator(".canvas-inspector")
    const tray = page.getByRole("group", { name: "画布选择操作" })
    const sides = new Set()
    for (const card of cards) {
      const tile = page.getByTestId("rf__node-" + card.id)
      const face = tile.locator(".flow-face")
      const edit = tile.locator(".signal-actions").getByRole("button", { name: "编辑", exact: true })
      await tile.hover()
      await edit.waitFor()
      assert.equal((await face.boundingBox())!.width, 288)
      assert.equal(await tile.locator(".signal-actions").getByRole("button").count(), card.nodeKind === "task" ? 6 : 3)
      assert.equal(await edit.getAttribute("type"), "button")
      assert.ok(await edit.locator('img[src="/cursors/pencil.png"]').isVisible())
      if (card.nodeKind === "task") assert.ok(await face.getByText(/1\/8/).isVisible())
      if (card.nodeKind === "requirement") {
        assert.ok(await tile.getByText(/子 Task/).isVisible())
        assert.equal(await tile.getByRole("button", { name: "执行浮窗" }).count(), 0)
      }

      await edit.click()
      await popup.getByLabel("Markdown 正文").waitFor()
      assert.equal(await popup.getByRole("textbox", { name: "标题", exact: true }).inputValue(), card.title)
      const box = (await popup.boundingBox())!
      assert.ok(Math.abs(box.width - 520) <= 1 && Math.abs(box.height - 620) <= 1, JSON.stringify(box))
      const outline = await popup.evaluate((el) => [getComputedStyle(el).borderTopWidth, getComputedStyle(el).borderTopColor])
      assert.ok(parseFloat(outline[0]) >= 2)
      assert.equal(await face.evaluate((el) => getComputedStyle(el).outlineColor), outline[1])
      assert.equal(await face.getAttribute("data-editing"), "true")
      assert.equal(await face.getAttribute("data-selected"), "true")
      sides.add(await popup.getAttribute("data-side"))
      if (card.nodeKind === "requirement") {
        assert.equal(await tray.getByRole("button", { name: "执行浮窗" }).count(), 0)
        assert.equal(await page.getByLabel("需求执行浮窗").count(), 0)
      }
      await page.keyboard.press("Escape")
      await popup.waitFor({ state: "detached" })
      assert.equal(await face.getAttribute("data-editing"), null)
      assert.ok(await edit.evaluate((el) => el === document.activeElement))
    }
    assert.deepEqual(sides, new Set(["left", "right"]))
    await tray.getByRole("button", { name: "编辑", exact: true }).click()
    assert.equal(await popup.getByLabel("标题", { exact: true }).inputValue(), "note")
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme })
      await page.waitForFunction((dark) => document.documentElement.classList.contains("dark") === dark, colorScheme === "dark")
      const [red, green, blue] = await popup.evaluate((el) => {
        const context = document.createElement("canvas").getContext("2d")!
        context.fillStyle = getComputedStyle(el).borderTopColor
        context.fillRect(0, 0, 1, 1)
        return Array.from(context.getImageData(0, 0, 1, 1).data)
      })
      assert.ok(blue > red && red > green, colorScheme + " 主题描边应为淡紫色")
    }
  })

  it("画布卡旁详情跟随缩放且编辑器不重挂，390px 抽屉保留整行正文", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "right", navCollapsed: true })
    const project = await req("POST", "/projects", { name: "定位窗口" }, 201)
    const node = await req("POST", "/nodes", { nodeKind: "idea", projectId: project.id, title: "目标议题", x: 230, y: 200 }, 201)
    await page.goto("/board")
    await page.evaluate((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: .8 }))
    }, project.id)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto("/canvas")
    await page.getByTestId("rf__node-" + node.id).dblclick()
    const popup = page.locator(".canvas-inspector")
    await popup.waitFor()
    assert.equal(await page.locator("aside.inspector").count(), 0)
    assert.equal(await page.locator("nav.workbench-dock").isVisible(), true)
    await popup.getByLabel("Markdown 正文").fill("保留编辑状态")
    await popup.getByRole("button", { name: "分栏" }).click()
    const first = await popup.getByLabel("Markdown 正文").elementHandle()
    const before = await popup.boundingBox()
    assert.ok(before)
    await page.getByLabel("放大", { exact: true }).click()
    await page.waitForFunction((x) => Math.abs(document.querySelector(".canvas-inspector")!.getBoundingClientRect().left - x) > 1, before!.x)
    assert.equal(await first!.evaluate((el) => el.isConnected), true)
    await page.setViewportSize({ width: 390, height: 800 })
    const drawer = page.locator("aside.inspector")
    await drawer.waitFor()
    const toolbar = (await drawer.getByRole("toolbar").boundingBox())!
    const field = (await drawer.getByLabel("Markdown 正文").boundingBox())!
    assert.ok(toolbar.x >= 0 && toolbar.x + toolbar.width <= 390 && field.width > 300)
    assert.equal(await drawer.getByLabel("Markdown 正文").inputValue(), "保留编辑状态")

  })

  it("详情操作逐层处理 Esc，演进版本失焦与关闭只保存一次，归档关闭卡旁详情", async (t) => {
    const { page, req } = await workbench(t)
    const p = (await req("GET", "/projects"))[0]
    const c: Canvas = await req("GET", "/canvas?space=" + p.id)
    const node = c.nodes.find((n) => n.nodeKind === "requirement")!
    await page.goto("/canvas")
    await page.getByTestId("rf__node-" + node.id).dblclick()
    const popup = page.locator(".canvas-inspector")
    const props = popup.getByRole("button", { name: "属性", exact: true })
    const sub = page.locator(".detail-subpanel[data-open]")
    await props.hover()
    await sub.waitFor()
    await props.click()
    await page.mouse.move(12, 100)
    await page.locator('.detail-subpanel[data-rail-pinned="true"]').waitFor()
    assert.equal((await sub.getByLabel("重要度", { exact: true }).boundingBox())!.height, 32)
    await sub.getByLabel("重要度", { exact: true }).click()
    await page.getByRole("listbox").waitFor()
    await page.keyboard.press("Escape")
    await page.getByRole("listbox").waitFor({ state: "hidden" })
    assert.ok(await sub.isVisible())
    const writes: string[] = []
    page.on("request", (r) => {
      if (r.method() === "PATCH" && r.url().endsWith("/nodes/" + node.id))
        writes.push(r.postDataJSON().targetVersion)
    })
    await sub.getByLabel("演进版本", { exact: true }).fill("v9")
    await sub.getByLabel("演进版本", { exact: true }).dispatchEvent("keydown", { key: "Escape", isComposing: true })
    assert.ok(await sub.isVisible())
    await page.keyboard.press("Escape")
    await sub.waitFor({ state: "hidden" })
    assert.ok(await props.evaluate((el) => document.activeElement === el))
    await page.keyboard.press("Escape")
    await popup.waitFor({ state: "hidden" })
    const entry = page.getByTestId("rf__node-" + node.id)
    assert.ok(await entry.evaluate((el) => el === document.activeElement))
    await page.waitForLoadState("networkidle")
    assert.deepEqual(writes, ["v9"])
    await entry.dblclick()
    await popup.getByRole("button", { name: "来源与子 Task" }).click()
    await page.locator(".selection-tray").getByRole("button", { name: "归档" }).click()
    await page.getByRole("alertdialog").getByRole("button", { name: "归档" }).click()
    await popup.waitFor({ state: "hidden" })
    assert.equal(await page.locator("aside.inspector").count(), 0)
    assert.equal(await sub.count(), 0)
  })

  for (const switchCard of [false, true]) {
    it(`归档等待回包时禁止重复提交，窄屏${switchCard ? "保留新打开的详情" : "关闭已归档详情"}`, async (t) => {
      const { page, req } = await workbench(t)
      const [first, second] = await Promise.all(["将归档", "保留详情"].map((title, i) =>
        req("POST", "/nodes", { title, nodeKind: "note", x: 400 + i * 400, y: 150 + i * 350 }, 201)))
      await page.addInitScript(() => {
        localStorage.setItem("remy.space", "none")
        localStorage.setItem("remy.viewport.none", JSON.stringify({ x: 0, y: 0, zoom: 1 }))
      })
      await page.emulateMedia({ reducedMotion: "reduce" })
      await page.goto("/canvas")
      await page.getByTestId("rf__node-" + first.id).dblclick()
      await page.locator(".canvas-inspector").waitFor()
      const archive = page.locator(".selection-tray").getByRole("button", { name: "归档" })
      const confirm = page.getByRole("alertdialog")
      const release = Promise.withResolvers<void>()
      let deletes = 0
      await page.route("**/api/nodes/" + first.id, async (route) => {
        if (route.request().method() !== "DELETE") return route.continue()
        deletes++
        await release.promise
        await route.fulfill({ response: await route.fetch() })
      })
      await archive.click()
      const sent = page.waitForRequest((r) => r.method() === "DELETE")
      await confirm.getByRole("button", { name: "归档" }).click()
      await sent
      await confirm.waitFor({ state: "hidden" })
      assert.ok(await archive.isDisabled())
      await archive.evaluate((el: HTMLButtonElement) => el.click())
      assert.equal(await confirm.count(), 0)
      if (switchCard) {
        await page.keyboard.press("Escape")
        await page.locator(".canvas-inspector").waitFor({ state: "detached" })
        await page.getByTestId("rf__node-" + second.id).dblclick()
      }
      await page.setViewportSize({ width: 390, height: 844 })
      const drawer = page.locator("aside.inspector")
      await drawer.getByLabel("Markdown 正文").waitFor()
      const refreshed = page.waitForResponse((r) => r.url().endsWith("/canvas?space=none") && r.ok())
      release.resolve()
      await refreshed
      await page.getByTestId("rf__node-" + first.id).waitFor({ state: "detached" })
      if (switchCard) {
        assert.ok(await drawer.getByLabel("Markdown 正文").isVisible())
        assert.equal(await drawer.getByRole("textbox", { name: "标题", exact: true }).inputValue(), second.title)
      } else await drawer.waitFor({ state: "detached" })
      assert.equal(deletes, 1)
    })
  }

  it("演进版本保存中不重复发保活请求，直接刷新时保活失败也能恢复并保存", async (t) => {
    const { page, req } = await workbench(t)
    const project = (await req("GET", "/projects"))[0]
    const canvas: Canvas = await req("GET", "/canvas?space=" + project.id)
    const node = canvas.nodes.find((n) => n.nodeKind === "requirement")!
    await page.addInitScript((id) => {
      const beforeReload = !sessionStorage.getItem("test.reload")
      sessionStorage.setItem("test.reload", "1")
      const fetch = window.fetch.bind(window)
      window.fetch = (url, init) => {
        if (beforeReload && init?.method === "PATCH" && String(url).endsWith("/nodes/" + id)) {
          if (init.keepalive) sessionStorage.setItem("test.keepalive", String(init.body))
          else sessionStorage.setItem("test.patch", String(init.body))
          return Promise.reject(new TypeError("刷新前写入断开"))
        }
        return fetch(url, init)
      }
    }, node.id)
    await page.goto("/canvas")
    const card = page.getByTestId("rf__node-" + node.id)
    const props = page.getByRole("toolbar", { name: "详情操作" }).getByRole("button", { name: "属性" })
    const panel = page.locator(".detail-subpanel[data-open]")
    const input = panel.getByLabel("演进版本")
    await card.dblclick()
    await props.hover()
    await input.fill("v9.7")
    const duringSave = await input.evaluate((el) => {
      el.blur()
      window.dispatchEvent(new PageTransitionEvent("pagehide"))
      return [sessionStorage.getItem("test.patch"), sessionStorage.getItem("test.keepalive")]
    })
    assert.deepEqual(duringSave, [JSON.stringify({ targetVersion: "v9.7" }), null])
    await input.fill("v9.8")
    assert.equal(await panel.getAttribute("data-rail-pinned"), "true")
    assert.ok(await input.evaluate((el) => el === document.activeElement))
    await page.reload()
    assert.deepEqual(await page.evaluate(() => JSON.parse(sessionStorage.getItem("test.keepalive")!)), { targetVersion: "v9.8" })
    assert.equal(await page.evaluate((id) => localStorage.getItem("remy.target-version." + id), node.id), "v9.8")
    await card.dblclick()
    await page.waitForFunction((id) => localStorage.getItem("remy.target-version." + id) === null, node.id)
    assert.equal((await req("GET", "/nodes/" + node.id)).node.targetVersion, "v9.8")
    await props.hover()
    assert.equal(await input.inputValue(), "v9.8")
    await input.focus()
    await page.keyboard.press("Escape")
    await panel.waitFor({ state: "hidden" })
    assert.ok(await props.isVisible())
  })

  it("从详情外置操作栏新增子 Task，推进、退回规划、验收并完结需求", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "操作栏验收" }, 201)
    const parent = await req("POST", "/nodes", {
      nodeKind: "requirement", projectId: project.id, title: "操作栏需求", x: 370, y: 200,
    }, 201)
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: .8 }))
    }, project.id)
    await page.goto("/canvas")
    const parentCard = page.getByTestId("rf__node-" + parent.id)
    await parentCard.dblclick()
    const toolbar = page.getByRole("toolbar", { name: "详情操作" })
    const panel = page.locator(".detail-subpanel[data-open]")
    const sources = toolbar.getByRole("button", { name: "来源与子 Task" })
    await sources.click()
    assert.equal(await page.locator(".canvas-inspector").getAttribute("data-side"), "right")
    assert.equal(await panel.getAttribute("data-side"), "right")
    await page.waitForFunction(() => {
      const child = document.querySelector(".detail-subpanel[data-open]")?.getBoundingClientRect()
      const parent = document.querySelector(".canvas-inspector")?.getBoundingClientRect()
      return child && parent && child.x >= parent.right
    })
    await panel.getByRole("button", { name: "新增子 Task" }).click()
    const form = page.getByRole("dialog", { name: "新增子 Task" })
    await form.getByLabel("Task 标题").fill("回归子任务")
    await form.getByRole("button", { name: "创建 Task" }).click()
    await form.waitFor({ state: "hidden" })
    if (!(await panel.isVisible())) await sources.click()
    await panel.getByRole("button", { name: /回归子任务/ }).click()
    await toolbar.getByRole("button", { name: "执行日志" }).click()
    const log = page.getByRole("dialog", { name: "执行日志" })
    const advance = async (labels: string[]) => {
      for (const label of labels) await log.getByRole("button", { name: "推进至" + label, exact: true }).click()
    }
    const toAccept = ["方案评审", "开发", "代码评审", "测试", "人工验收"]
    await advance(["规划", ...toAccept])
    await log.getByRole("button", { name: "退回 Plan" }).click()
    const returned = page.getByRole("dialog", { name: "退回 Plan" })
    await returned.getByLabel("退回原因").fill("补充验收步骤")
    await returned.getByRole("button", { name: "退回", exact: true }).click()
    await returned.waitFor({ state: "hidden" })
    await advance(toAccept)
    await log.getByRole("button", { name: "人工验收", exact: true }).click()
    await page.getByRole("alertdialog").getByRole("button", { name: "验收通过" }).click()
    await page.getByRole("alertdialog").waitFor({ state: "hidden" })
    const history = log.getByRole("tab", { name: "流转日志／追溯" })
    await history.click()
    await log.getByRole("button", { name: "查看需求" }).click()
    await sources.click()
    await panel.getByRole("button", { name: "完结需求" }).click()
    const done = page.waitForResponse((r) => r.url().endsWith("/requirements/" + parent.id + "/complete") && r.ok())
    await page.getByRole("alertdialog").getByRole("button", { name: "确认完结" }).click()
    await done
    const detail = await req("GET", "/nodes/" + parent.id)
    assert.equal(detail.node.status, "completed")
    assert.deepEqual(detail.children.map((c: { stage: string }) => c.stage), ["completed"])
  })

  it("卡旁详情暂隐后随平移恢复，悬停子窗不接管 Esc，失效目标不会降级为抽屉", async (t) => {
    const { page, req } = await workbench(t)
    const project = (await req("GET", "/projects"))[0]
    const canvas: Canvas = await req("GET", "/canvas?space=" + project.id)
    const node = canvas.nodes.find((n) => n.nodeKind === "requirement")!
    await page.goto("/canvas")
    const card = page.getByTestId("rf__node-" + node.id)
    await card.dblclick()
    const popup = page.locator(".canvas-inspector")
    const field = await popup.getByLabel("Markdown 正文").elementHandle()
    const move = async (x: number) => {
      const moved = page.waitForFunction((old) => document.querySelector(".react-flow__viewport")!.getAttribute("style") !== old,
        await page.locator(".react-flow__viewport").getAttribute("style"))
      // Pan from the uncovered canvas, away from the floating inspector and header.
      const point = await page.locator(".react-flow__pane").evaluate((pane) => {
        const area = pane.getBoundingClientRect()
        for (let y = area.top + 140; y < area.bottom; y += 50)
          for (let x = area.left + 100; x < area.right; x += 50)
            if (document.elementFromPoint(x, y) === pane) return { x, y }
      })
      assert.ok(point)
      await page.mouse.move(point.x, point.y)
      await page.mouse.wheel(x, 0)
      await moved
    }
    await move(4800)
    const hidden = page.locator(".canvas-inspector-position[data-anchor-hidden]")
    await hidden.waitFor({ state: "attached" })
    await popup.waitFor({ state: "hidden" })
    await move(-4800)
    await popup.waitFor()
    assert.ok(await field!.evaluate((el) => el.isConnected))
    await popup.getByRole("button", { name: "属性" }).hover()
    await page.locator(".detail-subpanel[data-open]").waitFor()
    await page.keyboard.press("Escape")
    await popup.waitFor({ state: "hidden" })
    await page.route("**/api/nodes/" + node.id, (route) => route.fulfill({
      status: 404, json: { error: { code: "not_found", message: "节点已移除" } },
    }))
    await req("DELETE", "/nodes/" + node.id)
    await card.dblclick()
    await card.waitFor({ state: "detached" })
    assert.equal(await page.locator("aside.inspector,.canvas-inspector,[data-rail-pinned=true]").count(), 0)
  })

  it("项目设置保存后可取消删除，非空项目删除后刷新、旧链接与窄屏恢复", async (t) => {
    const { page, req, db } = await workbench(t)
    const id = "seed_project_1"
    const url = "/board?project=" + id
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto(url)
    const settings = page.getByRole("button", { name: "项目设置", exact: true })
    const dialog = page.getByRole("dialog", { name: "编辑项目" })
    const confirm = page.getByRole("alertdialog")
    const workspace = page.getByLabel("切换工作空间", { exact: true })
    const filter = page.getByLabel("项目筛选", { exact: true })
    await settings.press("Enter")
    await dialog.getByLabel("项目名").fill("周五发布")
    await dialog.getByLabel("项目说明").fill("发布前复核")
    await dialog.getByLabel("本机目录").fill("/tmp/remy-test")
    await dialog.getByRole("button", { name: "高级设置" }).click()
    await pick(page, "类型", "工作项目")
    await dialog.getByLabel("T3 项目 ID").fill("project-1")
    await dialog.getByLabel("T3 环境标识").fill("env-1")
    await dialog.getByRole("button", { name: "保存" }).click()
    await dialog.waitFor({ state: "hidden" })
    await page.reload()
    await settings.click()
    assert.equal(await dialog.getByLabel("项目名").inputValue(), "周五发布")
    assert.equal(await dialog.getByLabel("项目说明").inputValue(), "发布前复核")
    assert.equal(await dialog.getByLabel("本机目录").inputValue(), "/tmp/remy-test")
    await dialog.getByRole("button", { name: "高级设置" }).click()
    assert.equal(await shown(dialog.getByRole("combobox", { name: "类型" })), "工作项目")
    assert.equal(await dialog.getByLabel("T3 项目 ID").inputValue(), "project-1")
    assert.equal(await dialog.getByLabel("T3 环境标识").inputValue(), "env-1")
    const before = snapshot(db)
    await dialog.getByLabel("项目名").fill("尚未保存")
    const remove = dialog.getByRole("button", { name: "删除项目" })
    await remove.click()
    await confirm.getByText(/7 张卡片、1 份草稿/).waitFor()
    assert.match(await confirm.innerText(), /周五发布/)
    assert.doesNotMatch(await confirm.innerText(), /尚未保存/)
    assert.equal(await confirm.getByRole("button", { name: "取消" }).evaluate((el) => document.activeElement === el), true)
    await page.keyboard.press("Escape")
    await confirm.waitFor({ state: "hidden" })
    assert.deepEqual(snapshot(db), before)
    assert.equal(await dialog.getByLabel("项目名").inputValue(), "尚未保存")
    const failures: string[] = []
    page.on("response", (response) => { if (response.status() === 404) failures.push(response.url()) })
    await remove.click()
    await confirm.getByRole("button", { name: "确认删除" }).click()
    await dialog.waitFor({ state: "hidden" })
    await page.waitForURL("**/board")
    await filter.getByText("全部项目").waitFor()
    assert.equal(await workspace.count(), 0)
    assert.equal(await settings.isDisabled(), true)
    assert.equal(await page.evaluate(() => localStorage.getItem("remy.space")), "none")
    assert.equal((await req("GET", "/projects/archived"))[0].name, "周五发布")
    await page.reload()
    await filter.getByText("全部项目").waitFor()
    await page.goto(url)
    await page.waitForURL("**/board")
    await filter.getByText("全部项目").waitFor()
    await page.goto("/canvas?project=" + id)
    await page.waitForURL("**/canvas")
    await workspace.getByText("无项目").waitFor()
    assert.deepEqual(failures, [])

    await page.setViewportSize({ width: 360, height: 720 })
    await page.getByRole("button", { name: "打开工作台导航" }).click()
    await page.getByRole("button", { name: "项目操作" }).click()
    await page.getByRole("menuitem", { name: "已删除项目" }).click()
    const deleted = page.getByRole("dialog", { name: "已删除项目" })
    await deleted.getByRole("button", { name: "恢复「周五发布」" }).press("Enter")
    await deleted.getByText("暂无已删除项目").waitFor()
    await deleted.getByRole("button", { name: "返回工作台" }).click()
    await pick(page, "切换工作空间", "周五发布")
    await settings.click()
    assert.equal(await dialog.getByLabel("项目名").inputValue(), "周五发布")
    await remove.click()
    await confirm.getByText(/7 张卡片、1 份草稿/).waitFor()
    assert.ok(await confirm.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await confirm.getByRole("button", { name: "取消" }).click()
    assert.equal((await req("GET", "/projects"))[0].id, id)
  })

  it("看板筛选另一个项目时，恢复项目会更新全局删列确认中的任务数", async (t) => {
    const { page, req, make } = await workbench(t)
    const { id } = await req("POST", "/projects", { name: "待恢复" }, 201)
    await make("task", "待恢复任务", id)
    const target = await req("POST", "/projects", { name: "当前筛选" }, 201)
    const board = "/board?track=global&filter=" + target.id
    const { columns } = await req("GET", board)
    await req("DELETE", "/projects/" + id)
    await page.goto("/board?project=" + target.id)
    const lane = page.getByRole("button", { name: "待澄清 泳道操作" })
    await lane.waitFor()
    await page.getByRole("button", { name: "项目操作" }).click()
    await page.getByRole("menuitem", { name: "已删除项目" }).click()
    const dialog = page.getByRole("dialog", { name: "已删除项目" })
    await dialog.getByRole("button", { name: "恢复「待恢复」" }).click()
    await dialog.getByRole("button", { name: "返回工作台" }).click()
    await dialog.waitFor({ state: "hidden" })
    await lane.click()
    await page.getByRole("menuitem", { name: "删除", exact: true }).click()
    const confirm = page.getByRole("alertdialog")
    await confirm.waitFor()
    assert.ok((await confirm.innerText()).includes("整个模板内有 " + columns[0].activeCount + " 条活动 Task"))
    assert.equal(await shown(page.getByLabel("项目筛选", { exact: true })), "当前筛选")
  })

  it("删除项目先保存本机草稿，保存失败保留编辑并能重试", async (t) => {
    const { page, req } = await workbench(t)
    let rejectSave = true
    let deletions = 0
    await page.route("**/api/drafts/seed_draft_1", (route) =>
      rejectSave && route.request().method() === "PATCH"
        ? route.fulfill({ status: 500, json: { error: { message: "暂时不可用" } } })
        : route.continue())
    page.on("request", (request) => { if (request.method() === "DELETE") deletions++ })
    await page.goto("/canvas?project=seed_project_1")
    await page.getByRole("button", { name: "草稿簿", exact: true }).click()
    await page.getByLabel("草稿正文").fill("删除前的最后一笔")
    await page.getByRole("button", { name: "项目设置", exact: true }).click()
    await page.getByRole("button", { name: "删除项目", exact: true }).click()
    const confirm = page.getByRole("alertdialog")
    await confirm.getByRole("button", { name: "确认删除" }).click()
    await confirm.getByText(/草稿未能保存/).waitFor()
    assert.equal(deletions, 0)
    assert.deepEqual(await req("GET", "/projects/archived"), [])
    rejectSave = false
    await confirm.getByRole("button", { name: "重试删除" }).click()
    await confirm.waitFor({ state: "hidden" })
    assert.equal(deletions, 1)
    await page.getByLabel("切换工作空间", { exact: true }).getByText("无项目").waitFor()
    assert.deepEqual(await req("GET", "/drafts?status=all"), [])
    await req("POST", "/projects/seed_project_1/restore")
    assert.equal((await req("GET", "/drafts/seed_draft_1")).bodyMd, "删除前的最后一笔")
  })

  it("全部项目中删除前保存卡片，失败可重试，提交时不重复删除并清掉关联详情和聚焦", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left" })
    await page.goto("/board")
    await requirementRow(page, "建立可复用的稿件结构").click()
    await page.getByRole("button", { name: "整理三种开场样例", exact: true }).click()
    let rejectSave = true
    await page.route("**/api/nodes/seed_node_6", (route) =>
      rejectSave && route.request().method() === "PATCH"
        ? route.fulfill({ status: 500, json: { error: { message: "保存失败" } } })
        : route.continue())
    await page.getByLabel("Markdown 正文").fill("已保存的卡片修改")
    assert.ok(await page.getByRole("button", { name: "项目设置", exact: true }).isDisabled())
    await page.getByRole("button", { name: "UGC 写作助手 · 项目设置" }).click()
    await page.getByRole("button", { name: "删除项目", exact: true }).click()
    const confirm = page.getByRole("alertdialog")
    await confirm.getByRole("button", { name: "确认删除" }).click()
    await confirm.getByText(/卡片编辑尚未保存/).waitFor()
    rejectSave = false
    const gate = Promise.withResolvers<void>()
    let count = 0
    await page.route("**/api/projects/seed_project_1", async (route) => {
      count++
      await gate.promise
      await route.continue()
    })
    const pending = page.waitForRequest((r) => r.method() === "DELETE")
    await confirm.getByRole("button", { name: "重试删除" }).click()
    await pending
    await page.keyboard.press("Escape")
    assert.ok(await confirm.getByRole("button", { name: "删除中…" }).isDisabled())
    gate.resolve()
    await confirm.waitFor({ state: "hidden" })
    await page.getByLabel("Markdown 正文").waitFor({ state: "hidden" })
    await activeRequirement(page).filter({ hasText: "全览" }).waitFor()
    assert.equal(await shown(page.getByLabel("项目筛选", { exact: true })), "全部项目")
    assert.equal(count, 1)
    await req("POST", "/projects/seed_project_1/restore")
    assert.equal((await req("GET", "/nodes/seed_node_6")).node.bodyMd, "已保存的卡片修改")
  })

  it("最后一个项目删除后仍可从菜单逐项恢复，失败重试不影响另一项目", async (t) => {
    const { page, req } = await workbench(t)
    await req("DELETE", "/projects/seed_project_1")
    await req("DELETE", "/projects/seed_project_2")
    await page.goto("/canvas")
    const settings = page.getByRole("button", { name: "项目设置", exact: true })
    assert.ok(await settings.isDisabled())
    await page.getByRole("button", { name: "项目操作" }).click()
    assert.ok(await page.getByRole("menuitem", { name: "编辑项目" }).isDisabled())
    await page.getByRole("menuitem", { name: "已删除项目" }).click()
    const dialog = page.getByRole("dialog", { name: "已删除项目" })
    await page.route("**/api/projects/seed_project_2/restore", (route) =>
      route.fulfill({ status: 500, json: { error: { message: "恢复失败" } } }), { times: 1 })
    await dialog.getByRole("button", { name: "恢复「KOC 稿件质检」" }).click()
    await dialog.getByText("恢复失败").waitFor()
    await dialog.getByRole("button", { name: "重试恢复「KOC 稿件质检」" }).click()
    await dialog.getByText("KOC 稿件质检").waitFor({ state: "hidden" })
    await dialog.getByRole("button", { name: "恢复「UGC 写作助手」" }).click({ trial: true })
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    await pick(page, "切换工作空间", "KOC 稿件质检")
    assert.deepEqual((await req("GET", "/projects/archived")).map((p: Project) => p.id), ["seed_project_1"])
  })

  it("项目直达链接打开有任务的分区，并保留该项目看板筛选和手动全览", async (t) => {
    const { page, req } = await workbench(t)
    const p = await req("POST", "/projects", { name: "校对工作室" }, 201)
    for (let i = 0; i < 3; i++) {
      const x = i * 1400
      const f = await req("POST", "/frames", {
        title: "分区 " + i, projectId: p.id, x, y: 80, width: 900, height: 500,
      }, 201)
      const n = await req("POST", "/nodes", {
        title: "校对第 " + i + " 稿", projectId: p.id, nodeKind: "task", x: x + 40, y: 150,
      }, 201)
      await req("PATCH", "/canvas/layout", {
        space: p.id, frames: [],
        nodes: [{ id: n.id, frameId: f.id, x: n.x, y: n.y, expectedLayoutRevision: n.layoutRevision }],
      })
    }
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/canvas?project=" + p.id)
    const card = page.locator('.flow-tile[data-kind=task]').filter({ hasText: "校对第 0 稿" })
    await card.waitFor()
    await page.waitForFunction(() => {
      const viewport = document.querySelector(".react-flow__viewport")!
      return new DOMMatrix(getComputedStyle(viewport).transform).a > 0.8
    })
    assert.ok((await card.boundingBox())!.width > 180)
    await page.getByRole("button", { name: "适配画布" }).click()
    await page.waitForFunction(() => {
      const viewport = document.querySelector(".react-flow__viewport")!
      return new DOMMatrix(getComputedStyle(viewport).transform).a < 0.5
    })
    await page.reload()
    await card.waitFor()
    await page.waitForFunction(() => document.querySelector('.flow-tile[data-kind=task]')!.getBoundingClientRect().width < 160)
    assert.ok((await card.boundingBox())!.width < 160)
    await page.getByRole("navigation").getByRole("button", { name: "后厨看板" }).click()
    await page.getByLabel("项目筛选", { exact: true }).waitFor()
    assert.equal(await shown(page.getByLabel("项目筛选", { exact: true })), p.name)
    assert.equal(new URL(page.url()).searchParams.get("project"), p.id)
  })

  it("看板卡片回菜品设计台定位，画布 Task 卡去后厨看板并按需求聚焦", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left" })
    const board = await req("GET", "/board?track=global&filter=all")
    const task = board.tasks.find(
      (n: { title: string }) => n.title === "整理三种开场样例",
    )
    await page.goto("/board")
    await boardTools(page, "尺寸")
    await page.getByRole("button", { name: "放大看板" }).click()
    await page
      .locator('[data-slot="kanban-item"]')
      .filter({ hasText: "整理三种开场样例" })
      .getByRole("button", { name: "回菜品设计台定位" })
      .click()
    await page.getByRole("heading", { name: "菜品设计台" }).waitFor()
    const node = page.getByTestId("rf__node-" + task.id)
    await node.waitFor()
    await page.waitForFunction((id) => {
      const r = document
        .querySelector(`[data-testid="rf__node-${id}"]`)
        ?.getBoundingClientRect()
      return !!r && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
    }, task.id)
    await node.getByRole("button", { name: "去后厨看板" }).click()
    await page.getByRole("heading", { name: "后厨看板" }).waitFor()
    await page.getByText("正在聚焦：建立可复用的稿件结构").waitFor()
    await boardTools(page, "尺寸")
    assert.equal(await page.getByRole("button", { name: /还原至/ }).innerText(), "110%")
    await page.waitForFunction((id) => {
      const card = document.querySelector(`[data-slot=kanban-item][data-value="${id}"]`)?.getBoundingClientRect()
      const area = document.querySelector("[data-board-scroll]")?.getBoundingClientRect()
      return card && area && card.left >= area.left && card.right <= area.right && card.top >= area.top && card.bottom <= area.bottom
    }, task.id)
    await page.getByRole("button", { name: "退出聚焦" }).click()
    await page.getByText("正在聚焦").waitFor({ state: "hidden" })
  })

  it("多框、空框与混合冻结只提供适用操作，删除框后卡片原位保留", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "选择组合" }, 201)
    const frames = []
    for (const [title, x] of [["空框", 100], ["混合状态", 590]] as const)
      frames.push(await req("POST", "/frames", { projectId: project.id, title, x, y: 180, width: 420, height: 420 }, 201))
    const [empty, mixed] = frames
    const members = []
    for (const title of ["开放议题", "冻结议题"])
      members.push(await req("POST", "/nodes", { projectId: project.id, nodeKind: "idea", title }, 201))
    await req("PATCH", "/canvas/layout", { space: project.id, frames: [], nodes: members.map((n, i) => ({
      id: n.id, frameId: mixed.id, expectedLayoutRevision: n.layoutRevision, x: 630, y: 250 + 150 * i,
    })) })
    await req("POST", "/evolution/freeze", { nodeIds: [members[1].id] })
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 20, y: 30, zoom: 1 }))
    }, project.id)
    await req("PATCH", "/settings", { navDock: "right" })
    await page.goto("/canvas")
    const frameHandle = (id: string) => page.getByTestId("rf__node-" + id).locator(".frame-handle")
    const tray = page.locator(".selection-tray")
    const remove = tray.getByRole("button", { name: "删除框" })
    for (const frame of [empty, mixed]) {
      await frameHandle(frame.id).click()
      await remove.waitFor()
      assert.equal(await tray.getByRole("button", { name: /冻结|解冻/ }).count(), 0)
    }
    await frameHandle(empty.id).click({ modifiers: ["Shift"] })
    await tray.getByText("已选 2 个框").waitFor()
    assert.equal(await remove.count(), 0)
    assert.equal(await tray.getByRole("textbox").count(), 0)
    const card = page.getByTestId("rf__node-" + members[0].id)
    await card.click({ modifiers: ["Shift"] })
    await tray.getByText("已选 1 张卡片").waitFor()
    assert.equal(await tray.getByRole("button", { name: /归档|删除框/ }).count(), 0)
    const layers = page.getByRole("region", { name: "图层" })
    await layers.locator(".layer-row").filter({ hasText: mixed.title }).click()
    await remove.click()
    await page.getByRole("alertdialog").getByRole("button", { name: "删除", exact: true }).click()
    await frameHandle(mixed.id).waitFor({ state: "detached" })
    const saved: Canvas = await req("GET", "/canvas?space=" + project.id)
    members.forEach((n, i) => {
      const actual = saved.nodes.find((item) => item.id === n.id)!
      assert.deepEqual([actual.canvasFrameId, actual.x, actual.y], [null, 630, 250 + 150 * i])
    })
  })

  it("转换目标消失后，点击纸张外可以关闭移动草稿簿", async (t) => {
    const { page, req } = await workbench(t)
    await page.setViewportSize({ width: 390, height: 850 })
    await page.goto("/canvas")
    await page.getByRole("heading", { name: "菜品设计台" }).waitFor()
    await page.keyboard.press("Control+j")
    const sheet = page.getByRole("dialog", { name: "草稿簿" })
    await sheet.getByRole("button", { name: "转换为节点" }).click()
    const dialog = page.getByRole("dialog", { name: "转换为节点" })
    await dialog.waitFor()
    await req("DELETE", "/drafts/seed_draft_1")
    await page.evaluate(() => window.dispatchEvent(new Event("online")))
    await dialog.waitFor({ state: "detached" })
    await page.mouse.click(40, 16)
    await sheet.waitFor({ state: "hidden" })
  })

  it("框选两张卡会点亮两行并取消待执行的图层定位，展开状态按空间保存", async (t) => {
    const { req, page } = await workbench(t)
    const project = await req("POST", "/projects", { name: "图层检验" }, 201)
    const frame = await req("POST", "/frames", { title: "独立框", projectId: project.id, x: 740, y: 230, width: 290, height: 210 }, 201)
    const nodes = []
    for (const [title, x] of [["卡片甲", 260], ["卡片乙", 550]] as const)
      nodes.push(await req("POST", "/nodes", { nodeKind: "idea", title, x, y: 90, projectId: project.id }, 201))
    await req("PATCH", "/settings", { navDock: "right" })
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.layers." + id, "{")
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 30, y: 60, zoom: 1 }))
    }, project.id)
    await page.goto("/canvas")
    await page.emulateMedia({ reducedMotion: "reduce" })
    const layers = page.getByRole("region", { name: "图层" })
    await layers.getByLabel("折叠独立框").click()
    assert.equal(await page.evaluate((id) => localStorage.getItem("remy.layers." + id), project.id), JSON.stringify({ [frame.id]: false }))
    // A short surface cannot fit the delayed target, but still accepts a real marquee gesture.
    const limit = await page.addStyleTag({ content: ".react-flow { height: 184px !important; }" })
    await layers.locator(".layer-row").filter({ hasText: frame.title }).click()
    await page.locator(`.react-flow__node.selected[data-id="${frame.id}"]`).waitFor({ state: "attached" })
    const a = (await page.getByTestId("rf__node-" + nodes[0].id).boundingBox())!
    const b = (await page.getByTestId("rf__node-" + nodes[1].id).boundingBox())!
    await page.mouse.move(a.x - 14, a.y - 12)
    await page.mouse.down()
    await page.mouse.move(b.x + 40, a.y + 12, { steps: 10 })
    await page.mouse.up()
    const selected = layers.locator('.layer-row[aria-current="location"]')
    await page.locator(".selection-tray").getByText("已选 2 张卡片").waitFor()
    assert.deepEqual((await selected.allTextContents()).sort(), ["卡片乙", "卡片甲"].sort())
    const viewport = page.locator(".react-flow__viewport")
    const before = await viewport.getAttribute("style")
    await limit.evaluate((el) => el.remove())
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    assert.equal(await viewport.getAttribute("style"), before)
    await pick(page, "切换工作空间", "UGC 写作助手")
    await layers.getByLabel("折叠选题与提案").waitFor()
    assert.equal(await selected.count(), 0)
    await pick(page, "切换工作空间", project.name)
    await layers.getByLabel("展开独立框").waitFor()
    assert.equal(await selected.count(), 0)
  })

  it("框标题等候回包时可以拖动、缩放和切框，失败的样式回滚且卸载只提交一次", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "并行改框" }, 201)
    const frames = []
    for (const [title, x] of [["甲框", 120], ["乙框", 720]] as const)
      frames.push(await req("POST", "/frames", { title, projectId: project.id, x, y: 180, width: 360, height: 240 }, 201))
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 40, y: 60, zoom: 1 }))
    }, project.id)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/canvas")
    const [first, second] = frames
    const gate = Promise.withResolvers<void>()
    const requests: object[] = []
    await page.route("**/api/frames/*", async (route) => {
      if (route.request().method() !== "PATCH") return route.continue()
      const patch = route.request().postDataJSON()
      requests.push(patch)
      if (patch.styleVariant) return route.fulfill({ status: 503, json: { error: { code: "busy", message: "样式保存失败" } } })
      const response = await route.fetch()
      if (route.request().url().endsWith(first.id)) await gate.promise
      await route.fulfill({ response })
    })
    const layers = page.getByRole("region", { name: "图层" })
    const tray = page.locator(".selection-tray")
    const title = tray.getByRole("textbox", { name: "矩形框标题" })
    const tile = page.getByTestId("rf__node-" + first.id)
    await layers.locator(".layer-row").filter({ hasText: first.title }).click()
    await title.fill("甲框定稿")
    await title.press("Enter")
    await tile.locator(".frame-handle").getByText("甲框定稿").waitFor()
    for (const [selector, dx, dy] of [[".frame-handle", 32, 20], [".react-flow__resize-control.bottom.right.handle", 48, 30]] as const) {
      const box = (await tile.locator(selector).boundingBox())!
      const x = box.x + box.width / 2, y = box.y + box.height / 2
      const saved = page.waitForResponse((r) => r.url().endsWith("/canvas/layout") && r.ok())
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + dx, y + dy, { steps: 8 })
      await page.mouse.up()
      await saved
    }
    await layers.locator(".layer-row").filter({ hasText: second.title }).click()
    await title.fill("乙框离开前保存")
    const saved = page.waitForResponse((r) => r.url().endsWith("/frames/" + second.id) && r.ok())
    await page.getByRole("navigation").getByRole("button", { name: "后厨看板", exact: true }).click()
    await saved
    const firstSaved = page.waitForResponse((r) => r.url().endsWith("/frames/" + first.id) && r.ok())
    gate.resolve()
    await firstSaved
    await page.getByRole("navigation").getByRole("button", { name: "菜品设计台", exact: true }).click()
    await layers.locator(".layer-row").filter({ hasText: "甲框定稿" }).click()
    await tray.getByRole("button", { name: "反转" }).click()
    await page.getByText("样式保存失败", { exact: true }).waitFor()
    await tray.locator('[data-pressed]').filter({ hasText: "标准" }).waitFor()
    assert.deepEqual(requests, [{ title: "甲框定稿" }, { title: "乙框离开前保存" }, { styleVariant: "inverse" }])
    const canvas: Canvas = await req("GET", "/canvas?space=" + project.id)
    const actual = canvas.frames.find((f) => f.id === first.id)!
    assert.ok(actual.x > first.x && actual.y > first.y && actual.width > first.width && actual.height > first.height)
    assert.deepEqual([actual.title, actual.styleVariant], ["甲框定稿", "default"])
    assert.equal(canvas.frames.find((f) => f.id === second.id)!.title, "乙框离开前保存")
  })

  it("缩放框回包延迟时立即拖动，保存新位置和新宽高", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "框尺寸回归" }, 201)
    const frame = await req("POST", "/frames", { title: "连续手势", projectId: project.id, x: 470, y: 160, width: 360, height: 240 }, 201)
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: 1 }))
    }, project.id)
    await page.goto("/canvas")
    const tile = page.getByTestId("rf__node-" + frame.id)
    const handle = tile.locator(".frame-handle")
    await handle.click()
    const writes: LayoutPatch[] = []
    const release = Promise.withResolvers<void>()
    await page.route("**/api/canvas/layout", async (route) => {
      writes.push(route.request().postDataJSON())
      const response = await route.fetch()
      if (writes.length === 1) await release.promise
      await route.fulfill({ response })
    })
    const drag = async (control: Locator, dx: number, dy: number) => {
      const rect = (await control.boundingBox())!
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + dx, y + dy, { steps: 6 })
      await page.mouse.up()
    }
    const resize = page.waitForRequest((r) => r.url().endsWith("/canvas/layout"))
    await drag(tile.locator(".react-flow__resize-control.bottom.right.handle"), 120, 80)
    const { width, height } = (await resize).postDataJSON().frames[0]
    assert.deepEqual([width, height], [480, 320])
    await drag(handle, 60, 40)
    assert.equal(writes.length, 1)
    const position = await tile.evaluate((el) => {
      const transform = new DOMMatrix(getComputedStyle(el).transform)
      return { x: transform.e, y: transform.f }
    })
    assert.ok(position.x > frame.x && position.y > frame.y)
    const dragged = page.waitForResponse((r) => r.url().endsWith("/canvas/layout")
      && r.request().postDataJSON().frames[0].x !== frame.x && r.ok())
    release.resolve()
    await dragged
    const saved = (await req("GET", "/canvas?space=" + project.id) as Canvas).frames[0]
    assert.deepEqual([saved.x, saved.y, saved.width, saved.height], [position.x, position.y, width, height])
    assert.equal(saved.layoutRevision, frame.layoutRevision + 2)
  })

  it("两种仅有本机副本的草稿都能阅读，转换入口保持禁用", async (t) => {
    const { page } = await workbench(t)
    await page.route("**/api/drafts", (route) => route.abort("internetdisconnected"))
    await page.route("**/api/drafts?status=all", (route) => route.fulfill({ json: [] }))
    for (const id of ["local_unsent", "efabcdee-6a0e-4a46-943f-db9738069cf5"]) {
      await page.goto("/board")
      await page.evaluate((id) => {
        localStorage.setItem("remy.space", "none")
        localStorage.setItem("remy.scratchpad.page.none", id)
        localStorage.setItem("remy.scratchpad.entry." + id, JSON.stringify({
          title: "本机备份", bodyMd: "未同步 " + id, baseRevision: 1, dirty: true, projectId: null,
          updatedAt: new Date().toISOString(),
        }))
      }, id)
      await page.reload()
      await page.locator(".kitchen").waitFor()
      await page.keyboard.press("Control+j")
      const body = page.getByLabel("草稿正文")
      await body.waitFor()
      assert.equal(await body.inputValue(), "未同步 " + id)
      assert.ok(await page.getByRole("button", { name: "转换为节点" }).isDisabled())
    }
  })

  for (const dpr of [1, 2]) {
    it(`DPR ${dpr} 的顶栏双主题、两侧导航和收放共用外壳边线及 32px 轴`, async (t) => {
      const { page, req } = await workbench(t, dpr)
      await req("PATCH", "/settings", { navDock: "left", navCollapsed: false, theme: "system" })
      const dock = page.locator(".workbench-dock")
      const glyph = dock.locator(".dock-icon img").first()
      const header = page.locator(".pipeline-header")
      for (const [route, name] of [["canvas", "tabletop"], ["board", "kitchen"]] as const) {
        await page.goto("/" + route)
        const art = header.locator(`.${name} svg`)
        await art.waitFor()
        assert.deepEqual(await art.evaluate((el) => [window.devicePixelRatio, el.clientWidth, el.clientHeight]), [dpr, 200, 100])
        assert.equal(await header.locator("img[data-layer]").count(), 0)
        const layers = headerLayers[name]
        await page.waitForFunction((paths) => paths.every((path) =>
          performance.getEntriesByName(new URL(path, location.origin).href).length > 0), layers)
        const images = await art.locator("image").evaluateAll((items) => Promise.all(items.map(async (item) => {
          const image = new Image()
          image.src = item.getAttribute("href")!
          await image.decode()
          return [new URL(image.src).pathname.slice(1), image.naturalWidth, image.naturalHeight]
        })))
        assert.deepEqual(images, layers.map((path) => artAssets.find(([asset]) => asset === path)))
      }
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme })
        await page.waitForFunction((dark) => document.documentElement.classList.contains("dark") === dark, scheme === "dark")
        for (const side of ["left", "right"]) {
          if (await dock.getAttribute("data-side") !== side) {
            await chooseDockItem(page, side === "left" ? "停靠到左侧" : "停靠到右侧")
            await page.locator(`nav[data-side="${side}"]`).waitFor()
          }
          for (const collapsed of [false, true]) {
            const label = collapsed ? "折叠浮栏" : "展开工作台导航"
            if (await dock.getByLabel(label).isVisible()) await dock.getByLabel(label).click()
            const width = collapsed ? 64 : 272
            await page.waitForFunction((w) => document.querySelector(".workbench-dock")?.getBoundingClientRect().width === w, width)
            const x = (await dock.boundingBox())!.x
            for (const item of [glyph, dock.locator(".dock-head img")]) {
              const box = (await item.boundingBox())!
              assert.equal(box.x + box.width / 2, x + 32)
            }
            const shells = await page.locator(".pipeline-header, .workbench-dock").evaluateAll((els) =>
              els.map((el) => [getComputedStyle(el, "::after").boxShadow, getComputedStyle(el, "::after").pointerEvents]))
            assert.equal(shells.length, 2)
            assert.deepEqual(shells[0], shells[1])
            assert.match(shells[0][0], /1\.25px inset/)
            assert.ok(shells[0][0].includes(scheme === "light" ? "35, 25, 23" : "223, 212, 199"))
            assert.equal(shells[0][1], "none")
            if (!collapsed) {
              for (const name of ["项目筛选", "项目操作"]) assert.equal((await dock.getByLabel(name).boundingBox())!.height, 36)
            }
          }
        }
      }
      for (const name of ["新建 Task", "新增泳道列"])
        assert.equal((await page.getByRole("button", { name, exact: true }).boundingBox())!.height, 32)
      assert.equal(await page.getByRole("button", { name: "看板模板操作" }).count(), 0)
      await page.getByRole("button", { name: "新增泳道列", exact: true }).click()
      await page.getByRole("dialog", { name: "新增泳道列" }).waitFor()
    })
  }

  it("执行中的 Task 不再展示卡面火焰，阶段文字仍可读", async (t) => {
    const { req, page } = await workbench(t)
    const project = await req("POST", "/projects", { name: "试火" }, 201)
    let task = await req("POST", "/nodes", { projectId: project.id, nodeKind: "task", title: "点火", x: 150, y: 200 }, 201)
    for (const toStage of ["plan", "review_plan", "coding"]) {
      task = await req("POST", "/streams/" + task.streamId + "/stage", { expectedStageRevision: task.stageRevision, action: "advance", toStage })
    }
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 40, zoom: 1 }))
    }, project.id)
    await page.goto("/canvas")
    const tile = page.locator('.flow-tile[data-kind="task"]').filter({ hasText: "点火" })
    await tile.waitFor()
    assert.equal(await tile.locator(".task-flame").count(), 0)
    await tile.getByText("开发").waitFor()
    assert.ok((await tile.boundingBox())!.height <= 72.5)
  })

  it("贴纸按钮上沿按压不漏点，且落笔和显字同步，整秤摆动具备可暂停动效", async (t) => {
    const { page, req } = await workbench(t)
    await page.goto("/canvas")
    const story = page.locator(".tabletop")
    await page.locator('.tabletop[data-scene-playing="true"]').waitFor()
    const strokes = await story.evaluate((el) => {
      const pencil = el.querySelector<SVGGElement>("g.recipe-write")!
      const reveal = el.querySelector<SVGRectElement>("clipPath rect")!
      const ink = el.querySelector<SVGImageElement>('image[data-layer="ink-line"]')!
      const animations = [pencil, reveal].map((part) => part.getAnimations()[0])
      for (const animation of animations) animation.pause()
      return [7, 14, 22, 31, 36, 43].map((percent) => {
        for (const animation of animations) animation.currentTime = percent * 60
        // Convert the actual pencil tip back into the 608×336 paper coordinates.
        const tip = new DOMPoint(134, 222).matrixTransform(pencil.getScreenCTM()!).matrixTransform(ink.getScreenCTM()!.inverse())
        const style = getComputedStyle(reveal)
        const edge = reveal.x.baseVal.value + reveal.width.baseVal.value
        const [x, y] = style.transformOrigin.split(" ").map(parseFloat)
        const point = new DOMPoint(edge - x, 222 - y).matrixTransform(new DOMMatrix(style.transform === "none" ? undefined : style.transform))
        return [tip.x, tip.y, point.x + x, point.y + y].map(Math.round)
      })
    })
    const inkPoints = [[96, 225], [104, 219], [108, 226], [119, 223], [124, 226], [134, 222]]
    assert.deepEqual(strokes, inkPoints.map(([x, y]) => [x, y, x, y]))
    await page.emulateMedia({ reducedMotion: "reduce" })
    assert.equal(await story.locator("g.recipe-write").evaluate((el) => getComputedStyle(el).animationName), "none")
    await page.emulateMedia({ reducedMotion: "no-preference" })

    let task = await req("POST", "/nodes", { nodeKind: "task", title: "方案复核的秤" }, 201)
    for (const stage of ["plan", "review_plan"]) {
      task = await req("POST", "/streams/" + task.streamId + "/stage", {
        expectedStageRevision: task.stageRevision, action: "advance", toStage: stage,
      })
    }
    await page.goto("/board")
    const readout = page.locator(`[data-value="${task.id}"] [data-stage="review_plan"]`)
    await readout.scrollIntoViewIfNeeded()
    await readout.waitFor()
    assert.equal(await readout.locator(".stage-prop, .stage-art").count(), 0)

    const keyBtn = page.getByRole("button", { name: "新建 Task", exact: true })
    await keyBtn.waitFor()
    const box = (await keyBtn.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 1)
    await page.mouse.down()
    await page.waitForTimeout(200)
    await page.mouse.up()
    await page.getByRole("dialog").waitFor()
  })
})
