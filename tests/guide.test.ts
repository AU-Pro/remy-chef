import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { it } from "node:test"
import { chromium, type Page } from "playwright"
import { root } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import { setup } from "./support"

async function screenshot(page: Page, name: string) {
  const dir = process.env.REMY_GUIDE_SHOTS
  if (!dir) return
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: join(dir, name + ".png"), animations: "disabled" })
}

async function checkChapter(page: Page, id: string) {
  await page.waitForURL("**/guide#" + id)
  const heading = id === "top" ? page.locator("h1") : page.locator("#" + id + " h2")
  await heading.waitFor()
  const box = await heading.boundingBox()
  const bar = await page.getByRole("banner").boundingBox()
  assert.ok(box && bar && box.y >= bar.height && box.y < page.viewportSize()!.height, id)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
}

const stepNames = ["写草稿", "拆任务", "找任务", "推进", "验收", "完结"]

async function waitForMenu(page: Page) {
  // Clicking during the menu animation can make Playwright scroll the page or miss the item.
  await page.getByRole("menu").evaluate(async (menu) => {
    await Promise.all(menu.getAnimations().map((animation) => animation.finished))
  })
}

async function checkDesktopDemo(page: Page) {
  const trigger = page.getByRole("navigation", { name: "章节目录" }).getByRole("button", { name: /播放演示/ })
  const demo = page.getByRole("dialog", { name: /周五复盘.*操作演示/ })
  const button = (name: string) => demo.getByRole("button", { name, exact: true })
  const tab = (step: number) => demo.getByRole("tab", { name: stepNames[step - 1] })
  const panel = demo.getByRole("tabpanel")
  const scene = panel.locator("[inert][aria-hidden=true]")
  const focus = page.locator(":focus")
  const y = await page.evaluate(() => scrollY)

  async function checkStep(step: number) {
    await demo.getByRole("tab", { name: stepNames[step - 1], selected: true }).waitFor()
    assert.equal(await panel.getAttribute("aria-labelledby"), await tab(step).getAttribute("id"))
    assert.equal(await demo.getByRole("status").innerText(), step + " / 6")
    assert.equal(await button("上一步").isDisabled(), step === 1)
    assert.equal(await button("下一步").isDisabled(), step === 6)
  }

  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.clock.pauseAt(new Date("2026-01-01T01:00:00Z"))
  await trigger.click()
  await page.clock.runFor(100)
  await button("关闭演示").and(focus).waitFor()
  assert.equal(await demo.getByRole("tab").count(), 6)
  assert.ok(await demo.getByRole("tab").evaluateAll((tabs) => tabs.every((tab) => {
    const panel = document.getElementById(tab.getAttribute("aria-controls")!)
    return panel?.getAttribute("role") === "tabpanel" && panel.getAttribute("aria-labelledby") === tab.id
  })))
  await checkStep(1)
  await panel.hover()
  await page.clock.runFor(4899)
  await checkStep(1)
  await page.clock.runFor(1)
  await checkStep(2)

  await page.clock.runFor(2000)
  const frame = await scene.elementHandle()
  await button("暂停").click()
  assert.equal(await scene.getAttribute("data-scene-static"), "false")
  assert.equal(await scene.getAttribute("data-scene-playing"), "false")
  assert.ok(await scene.evaluate((el) => {
    const animations = el.getAnimations({ subtree: true }).filter((item) => item instanceof CSSAnimation)
    return animations.length > 0 && animations.every((item) => item.playState !== "running")
  }))
  await page.clock.runFor(10000)
  await checkStep(2)
  await button("播放").click()
  assert.ok(await frame.evaluate((el) => el.isConnected))
  assert.equal(await scene.getAttribute("data-scene-playing"), "true")
  await page.clock.runFor(2999)
  await checkStep(2)
  await page.clock.runFor(1)
  await checkStep(3)
  for (let step = 4; step <= 6; step++) {
    await page.clock.runFor(5000)
    await checkStep(step)
  }
  await page.clock.runFor(4999)
  assert.ok(await button("暂停").isVisible())
  await page.clock.runFor(1)
  await button("重播").waitFor()
  await page.clock.runFor(10000)
  await checkStep(6)
  await button("重播").click()
  await checkStep(1)
  assert.equal(await scene.getAttribute("data-scene-playing"), "true")

  await page.clock.runFor(1200)
  const replayFrame = await scene.elementHandle()
  await button("暂停").press("Shift+Tab")
  await panel.and(focus).waitFor()
  await page.clock.runFor(6000)
  assert.ok(await panel.and(focus).isVisible())
  assert.equal(await scene.getAttribute("data-scene-playing"), "false")
  await checkStep(1)
  await button("播放").click()
  assert.ok(await replayFrame.evaluate((el) => el.isConnected))

  await button("关闭演示").press("Tab")
  await tab(1).and(focus).waitFor()
  await page.clock.runFor(6000)
  await checkStep(1)
  assert.equal(await scene.getAttribute("data-scene-playing"), "false")
  assert.ok(await replayFrame.evaluate((el) => el.isConnected))
  await page.keyboard.press("End")
  await tab(6).and(focus).waitFor()
  await page.keyboard.press("ArrowLeft")
  await tab(5).and(focus).waitFor()
  await checkStep(1)
  await page.keyboard.press("Enter")
  await checkStep(5)
  await page.keyboard.press("Home")
  await tab(1).and(focus).waitFor()
  await page.keyboard.press("ArrowRight")
  await tab(2).and(focus).waitFor()
  await page.keyboard.press("Space")
  await checkStep(2)
  await button("播放").click()
  await tab(4).click()
  await page.clock.runFor(6000)
  await checkStep(4)
  assert.equal(await scene.getAttribute("data-scene-static"), "true")
  await screenshot(page, "guide-demo-desktop-light")
  const result = await scene.elementHandle()
  await button("播放").click()
  assert.ok(await result.evaluate((el) => !el.isConnected))
  await button("下一步").click()
  await page.clock.runFor(6000)
  await checkStep(5)
  await button("上一步").click()
  await checkStep(4)

  await button("播放").click()
  await page.clock.runFor(4000)
  await page.keyboard.press("Escape")
  await page.clock.runFor(100)
  await demo.waitFor({ state: "hidden" })
  await trigger.and(focus).waitFor()
  assert.equal(await page.evaluate(() => scrollY), y)
  await trigger.press("Enter")
  await page.clock.runFor(4999)
  await button("关闭演示").and(focus).waitFor()
  await checkStep(1)
  await page.clock.runFor(1)
  await checkStep(2)
  await page.clock.resume()
  await button("关闭演示").click()
  await trigger.and(focus).waitFor()
  await checkChapter(page, "t3")
}

async function checkManualDemo(page: Page, mobile: boolean) {
  const trigger = page.getByRole("button", { name: mobile ? "目录" : /播放演示/ })
  const demo = page.getByRole("dialog", { name: /周五复盘.*操作演示/ })
  const close = demo.getByRole("button", { name: "关闭演示" })
  const panel = demo.getByRole("tabpanel")
  const y = await page.evaluate(() => scrollY)
  await trigger.click()
  if (mobile) {
    await waitForMenu(page)
    const item = page.getByRole("menuitem").first()
    assert.match(await item.innerText(), /播放演示/)
    await screenshot(page, "guide-demo-menu")
    await item.click()
    await page.getByRole("menu").waitFor({ state: "hidden" })
  }
  await close.and(page.locator(":focus")).waitFor()
  await page.clock.fastForward(30000)
  assert.ok(await demo.getByRole("tab", { name: "写草稿", selected: true }).isVisible())
  await demo.getByRole("button", { name: "播放", exact: true }).click()
  await page.clock.fastForward(5000)
  await demo.getByRole("tab", { name: "拆任务", selected: true }).waitFor()
  assert.equal(await panel.locator("[inert]").getAttribute("data-scene-static"), "true")
  for (const [index, name] of stepNames.entries()) {
    await demo.getByRole("tab", { name }).click()
    await demo.getByRole("tabpanel", { name }).waitFor()
    assert.equal(await panel.locator("[inert]").getAttribute("data-scene-static"), "true")
    for (const region of [demo, panel]) {
      assert.ok(await region.evaluate((el) => el.scrollWidth <= el.clientWidth), name)
    }
    await screenshot(page, `guide-demo-${mobile ? "mobile" : "desktop"}-${index + 1}`)
  }
  if (mobile) {
    await page.setViewportSize({ width: 320, height: 360 })
    assert.ok(await panel.evaluate((el) => el.scrollHeight > el.clientHeight))
    await panel.evaluate((el) => { el.scrollTop = el.scrollHeight })
    assert.ok(await panel.evaluate((el) => el.scrollTop > 0))
    for (const control of [close, demo.getByRole("button", { name: "上一步" })]) {
      const box = await control.boundingBox()
      assert.ok(box && box.y >= 0 && box.y + box.height <= 360)
    }
    await screenshot(page, "guide-demo-short")
    await page.setViewportSize({ width: 390, height: 844 })
    const play = demo.getByRole("button", { name: "播放", exact: true })
    const playY = (await play.boundingBox())!.y
    for (const name of stepNames) {
      await demo.getByRole("tab", { name }).click()
      assert.equal((await play.boundingBox())!.y, playY, name)
    }
    await page.setViewportSize({ width: 320, height: 640 })
  }
  await close.click()
  await demo.waitFor({ state: "hidden" })
  await trigger.and(page.locator(":focus")).waitFor()
  assert.equal(await page.evaluate(() => scrollY), y)
}

it("操作指南可独立访问、刷新定位，支持窄屏目录和保留工作台草稿", async (t) => {
  const cacheDir = mkdtempSync(join(tmpdir(), "remy-guide-"))
  const web = join(root, "apps/web")
  const vite = createRequire(join(web, "package.json"))("vite")
  const browser = await chromium.launch()
  let api: ReturnType<typeof listen>
  let frontend: ReturnType<typeof createServer>
  let server: Awaited<ReturnType<typeof vite.createServer>>
  t.after(async () => {
    await browser.close()
    if (frontend?.listening) await new Promise<void>((resolve) => frontend.close(() => resolve()))
    await server?.close()
    if (api?.listening) await new Promise<void>((resolve) => api.close(() => resolve()))
    rmSync(cacheDir, { recursive: true, force: true })
  })

  const { db } = setup(t)
  api = listen(db, 0, web)
  await once(api, "listening")
  const address = api.address()
  assert.ok(address && typeof address !== "string")
  const target = "http://127.0.0.1:" + address.port
  const response = await fetch(target + "/guide")
  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type")!, /text\/html/)
  assert.match(await response.text(), /<title>Remy/)
  assert.equal((await fetch(target + "/guide/missing")).status, 404)

  frontend = createServer()
  server = await vite.createServer({
    root: web, cacheDir, logLevel: "error",
    server: { middlewareMode: true, hmr: { server: frontend }, watch: null, proxy: { "/api": { target } } },
  })
  frontend.on("request", server.middlewares).listen(0, "127.0.0.1")
  await once(frontend, "listening")
  const clientAddress = frontend.address()
  assert.ok(clientAddress && typeof clientAddress !== "string")
  const context = await browser.newContext({
    baseURL: "http://127.0.0.1:" + clientAddress.port, viewport: { width: 1366, height: 900 },
    reducedMotion: "reduce", colorScheme: "light",
  })
  context.setDefaultTimeout(15000)
  const page = await context.newPage()
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") })
  const errors: string[] = []
  const requests: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("request", (request) => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith("/api/")) requests.push(request.method() + " " + pathname)
  })

  await page.goto("/guide")
  await page.getByRole("heading", { level: 1, name: "操作指南" }).waitFor()
  assert.match(await page.title(), /操作指南/)
  const nav = page.getByRole("navigation", { name: "章节目录" })
  await nav.waitFor()
  const ids = await nav.getByRole("link").evaluateAll((links) => links.map((el) => el.getAttribute("href")!.slice(1)))
  assert.deepEqual(ids, [
    "quick-start", "workspace", "scratchpad", "canvas", "editor", "board",
    "stages", "t3", "cryo", "shortcuts", "recovery", "principles",
  ])
  await page.waitForFunction(() => Array.from(document.images).every((image) => image.naturalWidth > 0))
  await screenshot(page, "guide-desktop")
  for (const id of ids) {
    await nav.locator('a[href="#' + id + '"]').click()
    await checkChapter(page, id)
    if (id === "board") {
      const guide = await page.locator("#board").innerText()
      assert.match(guide, /项目行的 1\/6[\s\S]*已完成 1 个/)
      assert.match(guide, /1\/2 是规划，2\/2 是方案评审/)
      assert.match(guide, /执行日志的 2\/8/)
      assert.match(guide, /派发下一个/)
      assert.match(guide, /新增挡板[\s\S]*Tab[\s\S]*上方那张卡/)
      assert.match(guide, /高 8 px，上下各留 14 px，共占 36 px/)
      assert.match(guide, /最后一列「已归档」并确认[\s\S]*不改变执行阶段[\s\S]*「撤销」/)
      assert.match(guide, /历史归档[\s\S]*画布按 Delete[\s\S]*完整放下[\s\S]*「展开更多」[\s\S]*全部归档/)
      await screenshot(page, "guide-board")
    }
  }
  const editor = await page.locator("#editor").innerText()
  assert.match(editor, /「卡片边框」[\s\S]*默认关闭[\s\S]*「开启边框」[\s\S]*2 px[\s\S]*跟随项目原色/)
  assert.match(editor, /图号只看当前需求的关联顺序[\s\S]*正文不会自动改写/)
  assert.match(await page.locator("#t3").innerText(), /授权本机 T3[\s\S]*Supervised[\s\S]*8 张[\s\S]*120,000/)
  const recovery = await page.locator("#recovery").innerText()
  assert.match(recovery, /数据库 v11[\s\S]*v10 只执行迁移 011[\s\S]*v9 依次执行 010、011/)
  assert.match(recovery, /保留已有图片和优先级/)
  await screenshot(page, "guide-principles")
  await page.goto("/guide#t3")
  await page.reload()
  await checkChapter(page, "t3")
  await nav.locator('[aria-current="location"][href="#t3"]').waitFor()
  assert.match(await page.locator("#t3").innerText(), /查看对话[\s\S]*20 条[\s\S]*50 条[\s\S]*100 条/)
  const requestCount = requests.length
  await checkDesktopDemo(page)
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" })
  await page.locator("html.dark").waitFor({ state: "attached" })
  await screenshot(page, "guide-dark")
  await checkManualDemo(page, false)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole("button", { name: "目录" }).click()
  await waitForMenu(page)
  await page.getByRole("menuitem", { name: "执行阶段与验收" }).click()
  await page.getByRole("menu").waitFor({ state: "hidden" })
  await checkChapter(page, "stages")
  await screenshot(page, "guide-mobile-dark")
  await page.emulateMedia({ colorScheme: "light" })
  await page.setViewportSize({ width: 320, height: 640 })
  await page.locator("#stages").evaluate((section) => section.scrollIntoView())
  await checkManualDemo(page, true)
  assert.equal(requests.length, requestCount)
  await page.getByRole("link", { name: "Remy" }).click()
  await checkChapter(page, "top")
  await screenshot(page, "guide-mobile")
  assert.deepEqual([...new Set(requests)], ["GET /api/settings"])

  await page.getByRole("link", { name: "返回工作台" }).click()
  await page.waitForURL("**/canvas")
  await page.getByRole("button", { name: "打开工作台导航" }).click()
  const sheet = page.getByRole("dialog", { name: "工作台导航" })
  const guideLink = sheet.getByRole("link", { name: "操作指南" })
  await guideLink.waitFor()
  await page.setViewportSize({ width: 640, height: 360 })
  await guideLink.focus()
  assert.ok(await guideLink.evaluate((el) => {
    const box = el.getBoundingClientRect()
    return box.y >= 0 && box.bottom <= innerHeight
  }))
  await page.setViewportSize({ width: 390, height: 844 })
  await sheet.getByRole("button", { name: "更多", exact: true }).click()
  await page.getByRole("menuitem", { name: "工作台设置" }).click()
  async function closeSettings() {
    // The menu and dialog overlap during the focus handoff. Escape belongs to the focused layer.
    const settings = page.getByRole("dialog", { name: "工作台设置" })
    await settings.and(page.locator(":focus-within:not([data-starting-style])")).waitFor()
    await page.locator('[data-slot="dropdown-menu-content"]').waitFor({ state: "detached" })
    await page.keyboard.press("Escape")
    await page.locator('[data-slot="dialog-content"]').waitFor({ state: "detached" })
  }
  await closeSettings()
  await sheet.getByRole("button", { name: "更多", exact: true }).and(page.locator(":focus")).waitFor()
  await page.keyboard.press("Escape")
  await sheet.waitFor({ state: "hidden" })

  await page.setViewportSize({ width: 1440, height: 900 })
  const dock = page.getByRole("navigation", { name: "工作台导航" })
  await dock.getByRole("button", { name: "草稿簿" }).click()
  const body = page.getByLabel("草稿正文")
  await body.fill("写到一半，先去看看指南")
  const popup = page.waitForEvent("popup")
  await dock.getByRole("link", { name: "操作指南" }).press("Enter")
  const guide = await popup
  await guide.getByRole("heading", { name: "操作指南", level: 1 }).waitFor()
  assert.equal(await guide.evaluate(() => window.opener), null)
  await guide.close()
  assert.equal(new URL(page.url()).pathname, "/canvas")
  assert.equal(await body.inputValue(), "写到一半，先去看看指南")
  await page.getByRole("button", { name: "关闭草稿簿" }).click()
  await dock.getByRole("button", { name: "更多", exact: true }).press("ArrowDown")
  await page.getByRole("menuitemradio", { name: "跟随系统" }).waitFor()
  await screenshot(page, "dock-more")
  await page.getByRole("menuitem", { name: "停靠到左侧" }).click()
  await page.locator('nav[data-side="left"]').waitFor()
  await dock.getByRole("button", { name: "折叠浮栏" }).press("Enter")
  await page.locator('nav[data-collapsed="true"]').waitFor()
  const more = dock.getByRole("button", { name: "更多", exact: true })
  await more.press("ArrowDown")
  await page.getByRole("menuitemradio", { name: "深色" }).click()
  await page.locator("html.dark").waitFor({ state: "attached" })
  await screenshot(page, "dock-collapsed")
  await page.keyboard.press("Escape")
  await more.and(page.locator(":focus")).waitFor()
  await more.press("Enter")
  await page.locator('[role="menu"]:focus-within').waitFor()
  await page.keyboard.press("End")
  await page.getByRole("menuitem", { name: "工作台设置" }).and(page.locator(":focus")).waitFor()
  await page.keyboard.press("Enter")
  await closeSettings()
  await more.and(page.locator(":focus")).waitFor()
  assert.deepEqual(errors, [])
})
