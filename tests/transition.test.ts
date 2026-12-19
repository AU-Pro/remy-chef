import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it, type TestContext } from "node:test"
import { chromium, type Browser, type Locator, type Page } from "playwright"
import type { Board } from "../packages/shared/src"
import { root } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import { setup } from "./support"

const shots = join(root, ".remy-tools/v08/motion")
async function capture(page: Page, name: string) {
  if (!process.env.REMY_MOTION_SHOTS) return
  mkdirSync(shots, { recursive: true })
  await page.screenshot({ path: join(shots, name + ".png") })
}

async function atRest(page: Page) {
  await page.waitForFunction(() =>
    !document.querySelector(".task-transfer, [data-flying-to], [data-departing], [data-work-view][inert]") &&
    getComputedStyle(document.querySelector("[data-work-view]")!).transform === "none" &&
    getComputedStyle(document.querySelector("[data-work-view]")!).opacity === "1",
  )
}

async function flight(page: Page, id: string, from: Locator, to: Locator, route: string, density: string) {
  const start = await from.boundingBox()
  assert.ok(start)
  if (route === "canvas" && density === "compact") {
    await from.getByRole("button", { name: /^任务操作 ·/ }).click()
    await page.locator("[data-slot=popover-content]").getByRole("button", { name: "回菜品设计台定位" }).click()
  } else {
    await from.getByRole("button", { name: route === "board" ? "去后厨看板" : "回菜品设计台定位" }).click()
  }
  // Hold the real animations at a deterministic midpoint for geometry and visual checks.
  await page.waitForFunction(() => {
    const proxy = document.querySelector(".task-transfer")
    if (!proxy?.getAnimations().length) return false
    for (const animation of proxy.getAnimations({ subtree: true })) {
      animation.pause()
      animation.currentTime = Number(animation.effect!.getTiming().duration) / 2
    }
    return true
  })
  const carrier = page.locator(".task-transfer")
  assert.equal(await carrier.getAttribute("data-task-id"), id)
  assert.equal(await carrier.evaluate((el) => el.inert && el.getAttribute("aria-hidden") === "true"), true)
  const middle = carrier.locator(".task-card")
  assert.equal(await middle.evaluate((el) => el.closest<HTMLElement>("[data-board-density]")?.dataset.boardDensity), density)
  if (density === "expanded") {
    assert.match(await middle.textContent() ?? "", /整理高频开场/)
    assert.match(await middle.textContent() ?? "", /建立可复用的稿件结构/)
  } else {
    assert.equal(await middle.locator(".lineage-chip").count(), 0)
  }
  assert.match(await middle.textContent() ?? "", /核对案例引用清单/)
  assert.ok(await middle.evaluate((el) => getComputedStyle(el.parentElement!).opacity === "1"))
  assert.equal(await to.evaluate((el) => getComputedStyle(el.parentElement!).opacity), "0")
  await page.waitForFunction(() => getComputedStyle(document.querySelector("[data-work-view]:not([inert])")!).transform === "none")
  const end = await to.boundingBox()
  const mid = await middle.boundingBox()
  assert.ok(end && mid)
  const centreX = (box: typeof end) => box.x + box.width / 2
  const centreY = (box: typeof end) => box.y + box.height / 2
  assert.ok(Math.abs(centreX(mid) - (centreX(start) + centreX(end)) / 2) < 4)
  assert.ok(centreY(mid) < (centreY(start) + centreY(end)) / 2 - 20)
  assert.ok(mid.width > Math.min(start.width, end.width))
  await capture(page, route + "-mid")
  const finalFace = carrier.locator(".transfer-face").last()
  await carrier.evaluate((el) => {
    for (const animation of el.getAnimations({ subtree: true }))
      animation.currentTime = Number(animation.effect!.getTiming().duration)
  })
  const finalBox = await finalFace.boundingBox()
  assert.ok(finalBox)
  assert.ok(Math.abs(centreX(finalBox) - centreX(end)) < 3)
  assert.ok(Math.abs(centreY(finalBox) - centreY(end)) < 3)
  assert.ok(Math.abs(finalBox.width - end.width) < 2)
  await carrier.evaluate((el) => el.getAnimations().forEach((animation) => animation.finish()))
  await atRest(page)
  assert.equal(await to.evaluate((el) => getComputedStyle(el.parentElement!).opacity), "1")
  await capture(page, route + "-end")
}

describe("工作台双向转场", () => {
  let dist: string, browser: Browser
  before(async () => {
    dist = mkdtempSync(join(tmpdir(), "remy-transition-"))
    const web = join(root, "apps/web")
    const vite = createRequire(join(web, "package.json"))("vite")
    await vite.build({ root: web, logLevel: "silent", build: { outDir: dist } })
    browser = await chromium.launch()
  })
  after(async () => {
    await browser?.close()
    rmSync(dist, { recursive: true, force: true })
  })

  async function workbench(t: TestContext, { mobile = false, record = false } = {}) {
    // Close requests before setup's in-memory database teardown.
    const video = record && process.env.REMY_MOTION_SHOTS
    let page: Page
    let server: ReturnType<typeof listen>
    t.after(async () => {
      await page?.close()
      if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
      if (video && page) await page.video()!.saveAs(join(shots, "round-trip.webm"))
    })
    const { db, req } = setup(t, true)
    server = listen(db, 0, dist)
    await once(server, "listening")
    const address = server.address()
    assert.ok(address && typeof address !== "string")
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1344, height: 900 }
    page = await browser.newPage({
      baseURL: "http://127.0.0.1:" + address.port,
      viewport,
      recordVideo: video ? { dir: dist, size: viewport } : undefined,
    })
    page.setDefaultTimeout(8000)
    const board: Board = await req("GET", "/board?track=global&filter=all")
    const task = board.tasks.find((n) => n.title === "核对案例引用清单")!
    await req("PATCH", "/settings", { navDock: "left" })
    await page.addInitScript(({ task, mobile }) => {
      const zoom = mobile ? 0.92 : 0.8
      localStorage.setItem("remy.space", task.projectId!)
      localStorage.setItem("remy.viewport." + task.projectId, JSON.stringify({
        x: (mobile ? 48 : 396) - task.x * zoom, y: 480 - task.y * zoom, zoom,
      }))
    }, { task, mobile })
    const canvas = page.locator(`.react-flow__node[data-id="${task.id}"] .flow-tile`)
    const card = page.locator(`[data-board-scroll] [data-slot=kanban-item][data-value="${task.id}"] .task-card`)
    const nav = page.getByRole("navigation", { name: "工作台导航" })
    return { page, task, canvas, card, nav, board }
  }

  it("从缩放的画布飞入需要横向滚动的泳道，再准确落回同 ID 的任务", async (t) => {
    const { page, task, canvas, card } = await workbench(t)
    await page.goto("/canvas")
    await canvas.waitFor()
    await capture(page, "canvas-start")
    await flight(page, task.id, canvas, card, "board", "standard")
    assert.ok(await page.locator("[data-board-scroll]").evaluate((el) => el.scrollLeft > 0))
    await page.getByText("正在聚焦：建立可复用的稿件结构").waitFor()
    await flight(page, task.id, card, canvas, "canvas", "standard")
  })

  for (const density of ["compact", "standard", "expanded"]) {
    it(density + " 从画布飞入折叠行，避开表头和行头，再准确落回同 ID 的任务", async (t) => {
      const { page, task, canvas, card } = await workbench(t)
      await page.addInitScript(({ project, density }) => {
        localStorage.setItem("remy.board.density.v1", density)
        localStorage.setItem("remy.board.collapsed.v1", JSON.stringify([project]))
      }, { project: task.projectId, density })
      await page.setViewportSize({ width: 1040, height: 760 })
      await page.goto("/canvas")
      await canvas.waitFor()
      await capture(page, "canvas-start")
      await flight(page, task.id, canvas, card, "board", density)
      await page.getByText("正在聚焦：建立可复用的稿件结构").waitFor()
      const row = page.locator(`section[data-project-key="${task.projectId}"]`)
      assert.equal(await row.locator("header button[aria-expanded]").getAttribute("aria-expanded"), "true")
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("remy.board.collapsed.v1")!)), [])
      const geometry = await card.evaluate((el) => {
        const board = el.closest<HTMLElement>("[data-board-scroll]")!
        const header = board.querySelector<HTMLElement>("[data-board-header]")!
        const row = el.closest("section[data-project-key]")!.querySelector("header")!
        const box = el.getBoundingClientRect()
        const area = board.getBoundingClientRect()
        const style = getComputedStyle(board)
        return {
          horizontal: board.scrollLeft,
          paddingTop: style.scrollPaddingTop, top: style.getPropertyValue("--board-stick-top"),
          expectedTop: header.offsetHeight + row.offsetHeight + "px",
          paddingLeft: style.scrollPaddingLeft, left: style.getPropertyValue("--board-stick-left").trim(),
          visible: box.left >= area.left && box.right <= area.right && box.bottom <= area.bottom &&
            box.top >= header.getBoundingClientRect().bottom && box.top >= row.getBoundingClientRect().bottom,
          hits: [box.top + 2, box.bottom - 2].every((y) =>
            el.contains(document.elementFromPoint(box.left + box.width / 2, y))),
        }
      })
      assert.ok(geometry.horizontal > 0, JSON.stringify(geometry))
      assert.equal(geometry.paddingTop, geometry.expectedTop)
      assert.equal(geometry.paddingTop, geometry.top)
      assert.equal(geometry.paddingLeft, "24px")
      assert.equal(geometry.paddingLeft, geometry.left)
      assert.ok(geometry.visible && geometry.hits, JSON.stringify(geometry))
      await flight(page, task.id, card, canvas, "canvas", density)
    })
  }

  it("通用导航重叠换场，快速反向导航没有残影", async (t) => {
    const { page, nav, canvas } = await workbench(t)
    await page.goto("/canvas")
    await canvas.waitFor()
    // Observe the commit itself: a busy browser can skip a whole 200 ms exit
    // between Playwright commands.
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const board = document.querySelector("[data-work-view=board]")
        if (!board) return
        const canvas = document.querySelector("[data-work-view=canvas][inert]")
        if (canvas && getComputedStyle(board).transform !== "none")
          document.body.dataset.viewsOverlap = "true"
        observer.disconnect()
      })
      observer.observe(document.querySelector("main")!, { childList: true })
    })
    await nav.getByRole("button", { name: "后厨看板", exact: true }).click()
    await page.locator("body[data-views-overlap]").waitFor()
    assert.equal(await page.locator(".task-transfer").count(), 0)
    await capture(page, "navigation")
    await nav.getByRole("button", { name: "菜品设计台", exact: true }).click()
    await atRest(page)
    await canvas.getByRole("button", { name: "去后厨看板" }).click()
    await page.locator(".task-transfer").waitFor({ state: "attached" })
    await nav.getByRole("button", { name: "菜品设计台", exact: true }).click()
    await atRest(page)
    assert.equal(await page.locator("[data-work-view]").count(), 1)
    assert.equal(await canvas.evaluate((el) => getComputedStyle(el.parentElement!).opacity), "1")
  })

  it("同名任务已移除时只保留正常导航，不把卡片送进别的任务", async (t) => {
    const { page, task, canvas, board } = await workbench(t)
    const other = board.tasks.find((item) => item.id !== task.id)!
    await page.route("**/api/board?*", (route) => route.fulfill({
      json: { ...board, tasks: [{ ...other, title: task.title }] },
    }))
    await page.goto("/canvas")
    await canvas.getByRole("button", { name: "去后厨看板" }).click()
    await page.locator(`[data-board-scroll] [data-value="${other.id}"] .task-card`).waitFor()
    await atRest(page)
    assert.equal(await page.locator("[data-board-scroll] .remy-highlight").count(), 0)
  })

  it("从全部项目跨空间定位，普通播放双向结束后仍能打开任务详情", async (t) => {
    const { page, board, nav } = await workbench(t, { record: true })
    const task = board.tasks.find((item) => item.title === "复核新品试用稿的功效表述")!
    const node = page.getByTestId("rf__node-" + task.id)
    const card = page.locator(`[data-board-scroll] [data-value="${task.id}"] .task-card`)
    const queries: string[] = []
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/board") queries.push(request.url())
    })
    await page.goto("/board")
    await card.waitFor()
    await card.getByRole("button", { name: "回菜品设计台定位" }).click()
    await page.locator(".task-transfer .flow-tile").waitFor()
    await atRest(page)
    assert.equal(await page.evaluate(() => localStorage.getItem("remy.space")), task.projectId)
    assert.ok(queries.every((url) => new URL(url).searchParams.get("filter") === "all"))
    await node.getByRole("button", { name: "去后厨看板" }).click()
    await page.locator(".task-transfer .task-card").waitFor()
    await atRest(page)
    await card.getByRole("button", { name: task.title, exact: true }).click()
    await page.getByRole("complementary", { name: "Task 详情" }).waitFor()
    await page.keyboard.press("Escape")
    await nav.getByRole("button", { name: "菜品设计台", exact: true }).click()
    await node.waitFor()
    await atRest(page)
  })

  it("窄屏定位与滚动中断可恢复，减少动效时保留键盘焦点和高亮", async (t) => {
    const { page, canvas, card } = await workbench(t, { mobile: true })
    await page.goto("/canvas")
    await canvas.getByRole("button", { name: "去后厨看板" }).click()
    await page.locator(".task-transfer .task-card").waitFor()
    await page.locator("[data-board-scroll]").evaluate((el) => { el.scrollLeft -= 80 })
    await atRest(page)
    await page.emulateMedia({ reducedMotion: "reduce" })
    const locate = card.getByRole("button", { name: "回菜品设计台定位" })
    await locate.focus()
    await locate.press("Enter")
    await canvas.locator(".remy-highlight").waitFor()
    assert.equal(await page.locator(".task-transfer").count(), 0)
    assert.equal(await page.locator("[data-work-view=canvas]").evaluate((el) => getComputedStyle(el).transform), "none")
    await page.waitForFunction(() => document.activeElement?.classList.contains("react-flow__node"))
    await atRest(page)
    await capture(page, "mobile-reduced")
    await canvas.getByRole("button", { name: "去后厨看板" }).press("Enter")
    await card.locator(".remy-highlight").waitFor()
    await page.waitForFunction(() => document.activeElement?.classList.contains("task-title"))
    assert.equal(await page.locator(".task-transfer").count(), 0)
    await atRest(page)
  })
})
