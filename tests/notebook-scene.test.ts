import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { it } from "node:test"
import { chromium, type Locator, type Page } from "playwright"
import { root } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import { setup } from "./support"

async function capture(page: Page, name: string) {
  const folder = process.env.REMY_SCENE_SHOTS
  if (folder) await page.screenshot({ path: join(folder, name + ".png"), animations: "disabled" })
}

async function box(element: Locator) {
  const bounds = await element.boundingBox()
  assert.ok(bounds)
  return bounds
}

it("顶栏场景让出画布角落点选和工具栏，草稿簿分栏、重试和触屏操作可用", async (t) => {
  const dist = mkdtempSync(join(tmpdir(), "remy-notebook-"))
  t.after(() => rmSync(dist, { recursive: true, force: true }))
  const web = join(root, "apps/web")
  const vite = createRequire(join(web, "package.json"))("vite")
  await vite.build({ root: web, logLevel: "silent", build: { outDir: dist } })
  const browser = await chromium.launch()
  const { db, req } = setup(t, true)
  const server = listen(db, 0, dist)
  t.after(async () => {
    await browser.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  await once(server, "listening")
  const addr = server.address()
  assert.ok(addr && typeof addr !== "string")
  const baseURL = "http://127.0.0.1:" + addr.port
  await req("PATCH", "/settings", { navDock: "right", navCollapsed: false })

  for (const mobile of [false, true]) {
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }
    const page = await browser.newPage({ baseURL, viewport, hasTouch: mobile, reducedMotion: "reduce" })
    page.setDefaultTimeout(8000)
    if (mobile) {
      const projects = await req("GET", "/projects")
      await page.addInitScript((ids: string[]) => {
        for (const id of ids)
          localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 24, y: 80, zoom: 1 }))
      }, [...projects.map((project: { id: string }) => project.id), "none"])
    }
    await page.goto("/canvas")
    const headerScene = page.locator(".pipeline-header .tabletop")
    const tray = page.locator(".creation-tray")
    const task = page.locator('.flow-tile[data-kind="task"]').first()
    const edit = task.getByRole("button", { name: "编辑", exact: true })
    const send = task.locator("[data-launch-task]")
    await task.waitFor()
    await task.evaluate((el) => el.scrollIntoView({ block: "center", inline: "center" }))
    await task.hover()
    await send.waitFor()
    await headerScene.locator('image[data-layer="plate"]').waitFor()
    const art = await box(headerScene)
    assert.equal(art.width, mobile ? 64 : 200)
    assert.equal(art.width / art.height, 2)
    assert.equal(await headerScene.getAttribute("data-scene-static"), "true")
    const canvas = page.getByLabel("菜品设计台画布", { exact: true })
    assert.equal(await canvas.locator(".header-art, .corner-scene").count(), 0)
    assert.ok(await page.evaluate((mobile) => {
      const x = mobile ? 60 : 168
      const y = window.innerHeight - (mobile ? 36 : 72)
      return document.elementFromPoint(x, y)?.classList.contains("react-flow__pane")
    }, mobile))
    assert.ok(await send.evaluate((el) => el.checkVisibility({ checkOpacity: true })))
    assert.ok(await edit.evaluate((el) => el.checkVisibility({ checkOpacity: true })))
    const proposal = page.locator('.flow-tile[data-kind="proposal"]').first()
    const proposalEdit = proposal.getByRole("button", { name: "编辑", exact: true })
    await capture(page, "canvas-" + viewport.width)
    if (mobile) {
      const bar = await box(tray)
      assert.ok(art.y + art.height < bar.y)
      await proposal.hover()
      assert.ok(await proposalEdit.evaluate((el) => el.checkVisibility({ checkOpacity: true })))
      await page.setViewportSize({ width: 320, height: 640 })
      const compact = await box(tray)
      assert.ok(compact.x >= 0 && compact.x + compact.width <= 320, JSON.stringify(compact))
      await page.setViewportSize(viewport)
    } else {
      const controls = await box(page.getByRole("group", { name: "画布视图操作" }))
      assert.ok(controls.x + controls.width <= (await box(tray)).x)
      await edit.focus()
      assert.ok(await edit.evaluate((el) => el === document.activeElement && el.checkVisibility({ checkOpacity: true })))
      assert.equal(await proposalEdit.evaluate((el) => el.checkVisibility({ checkOpacity: true })), false)
      const editButton = await proposalEdit.elementHandle()
      await proposalEdit.focus()
      await page.waitForFunction((el) =>
        el === document.activeElement && el.checkVisibility({ checkOpacity: true }), editButton)
      await page.getByLabel("放大", { exact: true }).focus()
      await page.waitForFunction((el) => !el.checkVisibility({ checkOpacity: true }), editButton)
      assert.ok(await edit.evaluate((el) => el.checkVisibility({ checkOpacity: true })))
      await proposal.hover()
      await page.waitForFunction((el) => el.checkVisibility({ checkOpacity: true }), editButton)
      await proposalEdit.click({ trial: true })
      await page.getByLabel("放大", { exact: true }).click()
      const zoom = page.getByLabel("画布缩放比例").getByText(/%/)
      await zoom.waitFor()
      await page.getByLabel("适配画布", { exact: true }).click()
      await zoom.waitFor({ state: "hidden" })
    }

    await tray.getByRole("button", { name: /草稿簿/ }).click()
    const paper = page.locator(".notebook-paper")
    const editor = paper.getByLabel("草稿正文")
    await editor.waitFor()
    const scene = await box(paper.locator('[data-corner="scratchpad"]'))
    const append = await box(paper.getByRole("button", { name: "追加 Markdown" }))
    const convert = await box(paper.getByRole("button", { name: "转换为节点" }))
    const writing = await box(editor)
    assert.ok(scene.x >= append.x + append.width && scene.x + scene.width <= convert.x)
    assert.ok(scene.y >= writing.y + writing.height)
    assert.match(await editor.evaluate((el) => getComputedStyle(el).cursor), /pencil.*2 30, text/)
    await capture(page, "notebook-" + viewport.width)
    await paper.getByRole("button", { name: "分栏" }).click()
    await page.emulateMedia({ colorScheme: "dark" })
    await page.waitForFunction(() => document.documentElement.classList.contains("dark"))
    const input = await box(editor)
    const preview = await box(paper.locator(".markdown"))
    assert.ok(mobile ? preview.y >= input.y + input.height : preview.x >= input.x + input.width)
    assert.ok(await paper.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await capture(page, "notebook-dark-split-" + viewport.width)

    const path = "/drafts/seed_draft_1"
    await page.route("**/api" + path, (route) => route.fulfill({
      status: 503, json: { error: { code: "unavailable", message: "暂时无法同步" } },
    }), { times: 1 })
    const title = paper.getByLabel("草稿标题")
    const next = mobile ? "收集读者提问" : "下周选题 · 常见问题"
    await title.fill(next)
    await title.press("Control+s")
    await paper.getByText("同步失败").waitFor()
    await paper.getByRole("button", { name: "重试" }).click()
    await paper.getByText("已同步").waitFor()
    assert.equal((await req("GET", path)).title, next)
    await page.close()
  }

  await t.test("画布按钮避开冷藏室与草稿簿，面板占满时隐藏，关闭后恢复", async () => {
    const page = await browser.newPage({ baseURL, viewport: { width: 768, height: 780 }, reducedMotion: "reduce" })
    page.setDefaultTimeout(8000)
    await page.goto("/canvas")
    const view = page.getByRole("group", { name: "画布视图操作" })
    const create = page.getByRole("group", { name: "画布创建工具" })
    const nav = page.getByRole("navigation")
    async function checkButtons(width: number, height = 780) {
      await page.setViewportSize({ width, height })
      await view.getByRole("button", { name: "一键整理" }).click({ trial: true })
      const buttons = view.or(create).getByRole("button")
      assert.equal(await buttons.count(), 9)
      const covered = await buttons.evaluateAll((items) => items.filter((button) => {
        const box = button.getBoundingClientRect()
        return !button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      }).map((button) => button.getAttribute("aria-label") || button.textContent))
      assert.deepEqual(covered, [], String(width))
    }
    await nav.getByRole("button", { name: "冷藏室", exact: true }).click()
    await page.getByRole("searchbox", { name: "搜索冷藏室" }).waitFor()
    await checkButtons(768)
    await checkButtons(820, 390)
    await view.getByRole("button", { name: "适配画布" }).click()
    await nav.getByRole("button", { name: "返回工作台导航" }).click()
    await nav.getByRole("button", { name: "草稿簿", exact: true }).click()
    await page.getByLabel("草稿正文").waitFor()
    await view.waitFor({ state: "hidden" })
    await create.waitFor({ state: "hidden" })
    for (const width of [1024, 1080, 1280, 1440]) await checkButtons(width)
    await page.setViewportSize({ width: 768, height: 780 })
    await create.waitFor({ state: "hidden" })
    await page.getByRole("button", { name: "关闭草稿簿" }).click()
    await checkButtons(768)
    await page.close()
  })
})
