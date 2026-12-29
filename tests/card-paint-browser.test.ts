import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it, type TestContext } from "node:test"
import { chromium, type Browser, type BrowserContext, type Page } from "playwright"
import { root } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import { setup } from "./support"

async function maybeShot(page: Page, name: string) {
  const shots = process.env.REMY_SCREENSHOT_DIR || process.env.REMY_PHASE3_SHOTS
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  await page.screenshot({ path: join(shots, name), animations: "disabled" })
}

describe("格式刷浏览器交互", () => {
  let dist: string, browser: Browser
  before(async () => {
    dist = mkdtempSync(join(tmpdir(), "remy-paint-"))
    const web = join(root, "apps/web")
    const vite = createRequire(join(web, "package.json"))("vite")
    await vite.build({ root: web, logLevel: "silent", build: { outDir: dist } })
    browser = await chromium.launch()
  })
  after(async () => {
    await browser?.close()
    rmSync(dist, { recursive: true, force: true })
  })

  async function workbench(t: TestContext) {
    let context: BrowserContext | undefined
    let server: ReturnType<typeof listen> | undefined
    t.after(async () => {
      await context?.close()
      if (server?.listening) await new Promise<void>((resolve) => server!.close(() => resolve()))
    })
    const api = setup(t, true)
    server = listen(api.db, 0, dist)
    await once(server, "listening")
    const addr = server.address()
    assert.ok(addr && typeof addr !== "string")
    context = await browser.newContext({
      baseURL: "http://127.0.0.1:" + addr.port,
      viewport: { width: 1600, height: 960 },
    })
    const page = await context.newPage()
    context.setDefaultTimeout(8000)
    return { ...api, page }
  }

  it("三视图互刷、跨项目默认色、Shift/Esc/空白、同色跳过、冲突拦截与撤销作用域", async (t) => {
    const { page, req } = await workbench(t)
    const alpha = await req("POST", "/projects", { name: "甲项目", color: "blue" }, 201)
    const beta = await req("POST", "/projects", { name: "乙项目", color: "rose" }, 201)
    const source = await req("POST", "/nodes", {
      nodeKind: "task", title: "源卡片", projectId: alpha.id, cardColor: "teal", cardWash: "deeper", x: 80, y: 140,
    }, 201)
    const canvasTarget = await req("POST", "/nodes", {
      nodeKind: "task", title: "画布目标", projectId: alpha.id, x: 420, y: 140,
    }, 201)
    const same = await req("POST", "/nodes", {
      nodeKind: "task", title: "同色卡片", projectId: alpha.id, cardColor: "teal", cardWash: "deeper", x: 80, y: 300,
    }, 201)
    const boardTarget = await req("POST", "/nodes", {
      nodeKind: "task", title: "看板目标", projectId: beta.id,
    }, 201)
    const follow = await req("POST", "/nodes", {
      nodeKind: "task", title: "跟随源卡", projectId: alpha.id, cardWash: "fade", x: 420, y: 300,
    }, 201)
    const cryoTarget = await req("POST", "/nodes", {
      nodeKind: "note", title: "冷藏目标", projectId: beta.id, x: 240, y: 460,
    }, 201)

    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: 1 }))
    }, alpha.id)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/canvas")

    const sourceFace = page.getByTestId("rf__node-" + source.id)
    await sourceFace.getByRole("button", { name: "格式刷 · 源卡片" }).click()
    await page.locator("[data-paint-bar]").waitFor()
    await maybeShot(page, "brush-light.png")

    const paintRequest = page.waitForRequest((r) => r.method() === "PATCH" && r.url().endsWith("/nodes/" + canvasTarget.id))
    await page.getByTestId("rf__node-" + canvasTarget.id).locator("[data-paint-target]").click()
    const request = await paintRequest
    assert.deepEqual(request.postDataJSON(), { cardColor: "teal", cardWash: "deeper" })
    assert.equal(request.headers()["x-remy-scope"], alpha.id)
    await page.locator("[data-paint-bar]").waitFor({ state: "hidden" })
    const painted = (await req("GET", "/nodes/" + canvasTarget.id)).node
    assert.deepEqual([painted.cardColor, painted.cardWash], ["teal", "deeper"])
    const undo = page.waitForResponse((r) => r.url().includes("/api/history/undo") && r.request().method() === "POST")
    await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z")
    assert.ok((await undo).ok())
    assert.equal((await req("GET", "/nodes/" + canvasTarget.id)).node.cardColor, null)

    await sourceFace.getByRole("button", { name: "格式刷 · 源卡片" }).click()
    await page.getByTestId("rf__node-" + same.id).locator("[data-paint-target]").click()
    await page.getByText("配色相同，已跳过").waitFor()
    await page.keyboard.press("Escape")
    await page.locator("[data-paint-bar]").waitFor({ state: "hidden" })

    await sourceFace.getByRole("button", { name: "格式刷 · 源卡片" }).click()
    await page.locator(".react-flow__pane").click({ position: { x: 40, y: 520 }, force: true })
    await page.locator("[data-paint-bar]").waitFor({ state: "hidden" })

    await page.goto("/board")
    await page.locator(`[data-value="${follow.id}"] .task-card`).getByRole("button", { name: "卡片属性 · 跟随源卡" }).click()
    await page.getByRole("button", { name: "复制配色" }).click()
    await page.keyboard.press("Escape")
    await page.getByRole("dialog", { name: "卡片属性" }).waitFor({ state: "hidden" })
    const betaCard = page.locator(`[data-value="${boardTarget.id}"] .task-card`)
    await betaCard.getByRole("button", { name: "卡片属性 · 看板目标" }).click()
    await page.getByRole("dialog", { name: "卡片属性" }).getByRole("button", { name: "粘贴配色" }).click()
    await page.keyboard.press("Escape")
    await page.getByRole("dialog", { name: "卡片属性" }).waitFor({ state: "hidden" })
    const pasted = (await req("GET", "/nodes/" + boardTarget.id)).node
    assert.equal(pasted.cardColor, null)
    assert.equal(pasted.cardWash, "fade")

    await page.locator(`[data-value="${source.id}"]`).getByRole("button", { name: "格式刷 · 源卡片" }).click()
    await page.keyboard.down("Shift")
    await page.locator(`[data-value="${boardTarget.id}"] [data-paint-target]`).click()
    await page.locator("[data-paint-bar]").waitFor()
    await page.keyboard.up("Shift")
    await page.locator("[data-paint-bar]").waitFor({ state: "hidden" })
    assert.equal((await req("GET", "/nodes/" + boardTarget.id)).node.cardColor, "teal")

    await req("POST", "/evolution/freeze", { nodeIds: [cryoTarget.id] })
    await page.getByRole("button", { name: "冷藏室", exact: true }).click()
    const cryo = page.getByRole("region", { name: "冷藏室" })
    await cryo.getByRole("button", { name: "更多操作 · 冷藏目标" }).click()
    await page.getByRole("menuitem", { name: "格式刷" }).click()
    await cryo.locator("[data-paint-bar]").waitFor()
    await cryo.locator(`[data-paint-target="${cryoTarget.id}"]`).click()
    await page.getByText("配色相同，已跳过").waitFor()
    await page.keyboard.press("Escape")

    await req("PATCH", "/nodes/" + canvasTarget.id, { cardColor: "pink", cardWash: null })
    await page.goto("/canvas")
    await page.getByTestId("rf__node-" + source.id).getByRole("button", { name: "格式刷 · 源卡片" }).click()
    let blocked = 0
    await page.route("**/api/nodes/" + canvasTarget.id, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue()
      blocked++
      await route.fulfill({ status: 409, json: { error: { code: "conflict", message: "卡片正在被其他人编辑" } } })
    })
    await page.getByTestId("rf__node-" + canvasTarget.id).locator("[data-paint-target]").click()
    await page.getByText("卡片正在被其他人编辑").waitFor()
    await page.locator("[data-paint-bar]").waitFor()
    assert.equal(blocked, 1)
    await page.unroute("**/api/nodes/" + canvasTarget.id)
    await page.getByTestId("rf__node-" + canvasTarget.id).locator("[data-paint-target]").press("Escape")
    await page.locator("[data-paint-bar]").waitFor({ state: "hidden" })
  })

  it("延迟 A 请求时按住 Shift 连续点击 A、B 两张卡，两者均收到 PATCH 且可逐次撤销", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "连刷项目", color: "blue" }, 201)
    const source = await req("POST", "/nodes", {
      nodeKind: "task", title: "连刷源卡", projectId: project.id, cardColor: "teal", cardWash: "deeper", x: 80, y: 140,
    }, 201)
    const cardA = await req("POST", "/nodes", {
      nodeKind: "task", title: "延迟卡A", projectId: project.id, x: 420, y: 140,
    }, 201)
    const cardB = await req("POST", "/nodes", {
      nodeKind: "task", title: "连刷卡B", projectId: project.id, x: 80, y: 300,
    }, 201)
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: 1 }))
    }, project.id)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/canvas")

    let releaseA!: () => void
    const gateA = new Promise<void>((resolve) => { releaseA = resolve })
    const patched: string[] = []
    await page.route("**/api/nodes/" + cardA.id, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue()
      patched.push(cardA.id)
      await gateA
      await route.continue()
    })
    await page.route("**/api/nodes/" + cardB.id, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue()
      patched.push(cardB.id)
      await route.continue()
    })

    await page.getByTestId("rf__node-" + source.id).getByRole("button", { name: "格式刷 · 连刷源卡" }).click()
    await page.locator("[data-paint-bar]").waitFor()
    await page.keyboard.down("Shift")
    await page.getByTestId("rf__node-" + cardA.id).locator("[data-paint-target]").click()
    await page.getByTestId("rf__node-" + cardB.id).locator("[data-paint-target]").click()
    const started = Date.now()
    while (!patched.includes(cardB.id) && Date.now() - started < 4000) await page.waitForTimeout(50)
    assert.ok(patched.includes(cardA.id), "A 的 PATCH 应已发出")
    assert.ok(patched.includes(cardB.id), "A 延迟时 B 仍应收到 PATCH")
    releaseA()
    const deadline = Date.now() + 4000
    while (Date.now() < deadline) {
      const a = (await req("GET", "/nodes/" + cardA.id)).node.cardColor
      const b = (await req("GET", "/nodes/" + cardB.id)).node.cardColor
      if (a === "teal" && b === "teal") break
      await page.waitForTimeout(50)
    }
    await page.keyboard.up("Shift")
    await page.locator("[data-paint-bar]").waitFor({ state: "hidden" })
    assert.equal((await req("GET", "/nodes/" + cardA.id)).node.cardColor, "teal")
    assert.equal((await req("GET", "/nodes/" + cardB.id)).node.cardColor, "teal")

    const undo = async () => {
      const response = page.waitForResponse((r) => r.url().includes("/api/history/undo") && r.request().method() === "POST")
      await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z")
      assert.ok((await response).ok())
    }
    await undo()
    const afterFirst = [
      (await req("GET", "/nodes/" + cardA.id)).node.cardColor,
      (await req("GET", "/nodes/" + cardB.id)).node.cardColor,
    ]
    assert.equal(afterFirst.filter((color) => color === "teal").length, 1)
    await undo()
    assert.equal((await req("GET", "/nodes/" + cardA.id)).node.cardColor, null)
    assert.equal((await req("GET", "/nodes/" + cardB.id)).node.cardColor, null)
  })

  it("未按 Shift 单刷时延迟 A 的 PATCH，A 返回前点击 B 只发出一次 PATCH", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "单刷项目", color: "blue" }, 201)
    const source = await req("POST", "/nodes", {
      nodeKind: "task", title: "单刷源卡", projectId: project.id, cardColor: "teal", cardWash: "deeper", x: 80, y: 140,
    }, 201)
    const cardA = await req("POST", "/nodes", {
      nodeKind: "task", title: "单刷卡A", projectId: project.id, x: 420, y: 140,
    }, 201)
    const cardB = await req("POST", "/nodes", {
      nodeKind: "task", title: "单刷卡B", projectId: project.id, x: 80, y: 300,
    }, 201)
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: 1 }))
    }, project.id)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/canvas")

    let releaseA!: () => void
    const gateA = new Promise<void>((resolve) => { releaseA = resolve })
    const patched: string[] = []
    await page.route("**/api/nodes/" + cardA.id, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue()
      patched.push(cardA.id)
      await gateA
      await route.continue()
    })
    await page.route("**/api/nodes/" + cardB.id, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue()
      patched.push(cardB.id)
      await route.continue()
    })

    await page.getByTestId("rf__node-" + source.id).getByRole("button", { name: "格式刷 · 单刷源卡" }).click()
    await page.locator("[data-paint-bar]").waitFor()
    await page.getByTestId("rf__node-" + cardA.id).locator("[data-paint-target]").click()
    const started = Date.now()
    while (!patched.includes(cardA.id) && Date.now() - started < 4000) await page.waitForTimeout(50)
    assert.ok(patched.includes(cardA.id), "A 的 PATCH 应已发出")
    await page.getByTestId("rf__node-" + cardB.id).locator("[data-paint-target]").click()
    await page.waitForTimeout(200)
    assert.deepEqual(patched, [cardA.id])
    assert.equal((await req("GET", "/nodes/" + cardB.id)).node.cardColor, null)
    releaseA()
    const deadline = Date.now() + 4000
    while (Date.now() < deadline) {
      if ((await req("GET", "/nodes/" + cardA.id)).node.cardColor === "teal") break
      await page.waitForTimeout(50)
    }
    await page.locator("[data-paint-bar]").waitFor({ state: "hidden" })
    assert.deepEqual(patched, [cardA.id])
    assert.equal((await req("GET", "/nodes/" + cardA.id)).node.cardColor, "teal")
    assert.equal((await req("GET", "/nodes/" + cardB.id)).node.cardColor, null)
  })

  it("中等宽度看板激活格式刷时提示条不遮挡工具条与顶栏", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "看板提示条", color: "violet" }, 201)
    const source = await req("POST", "/nodes", {
      nodeKind: "task", title: "看板刷色源", projectId: project.id, cardColor: "teal", cardWash: "deeper",
    }, 201)
    await req("POST", "/nodes", {
      nodeKind: "task", title: "看板刷色目标", projectId: project.id,
    }, 201)
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
    }, project.id)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/board")
    await page.locator(`[data-value="${source.id}"]`).getByRole("button", { name: "格式刷 · 看板刷色源" }).click()
    await page.locator("[data-paint-bar]").waitFor()

    for (const [width, height, reserved] of [[1100, 800, 95], [905, 800, 80]] as const) {
      await page.setViewportSize({ width, height })
      await page.waitForFunction((headerH) => {
        const bar = document.querySelector("[data-paint-bar]")
        const group = document.querySelector('[aria-label="看板工具"]')
        const header = document.querySelector(".pipeline-header")
        return !!bar && !!group && !!header &&
          header.closest("main")!.style.getPropertyValue("--header-h") === headerH + "px"
      }, reserved)
      const boxes = await page.evaluate(() => {
        const bar = document.querySelector("[data-paint-bar]")!.getBoundingClientRect()
        const toolbar = document.querySelector('[aria-label="看板工具"]')!.closest(".pointer-events-auto")!.getBoundingClientRect()
        const header = document.querySelector(".pipeline-header")!.getBoundingClientRect()
        const card = document.querySelector("[data-board-scroll] [data-slot='kanban-item']")?.getBoundingClientRect()
        return {
          bar: { top: bar.top, bottom: bar.bottom },
          toolbar: { top: toolbar.top, bottom: toolbar.bottom },
          header: { top: header.top, bottom: header.bottom },
          card: card ? { top: card.top } : null,
        }
      })
      assert.ok(boxes.bar.bottom <= boxes.toolbar.top, width + "px 下提示条应位于工具条上方")
      assert.ok(boxes.bar.top >= boxes.header.bottom, width + "px 下提示条不应遮挡顶栏")
      if (boxes.card) assert.ok(boxes.card.top >= boxes.bar.bottom, width + "px 下提示条不应遮挡首行卡片")
    }
  })

  it("冷藏室可刷另一张卡并用 all 撤销，切换画布或看板会退出格式刷", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "冷藏刷色", color: "rose" }, 201)
    const source = await req("POST", "/nodes", {
      nodeKind: "note", title: "冷藏源卡", projectId: project.id, cardColor: "teal", cardWash: "deeper",
    }, 201)
    const target = await req("POST", "/nodes", {
      nodeKind: "note", title: "冷藏另一张", projectId: project.id,
    }, 201)
    const canvasCard = await req("POST", "/nodes", {
      nodeKind: "task", title: "画布源卡", projectId: project.id, cardColor: "pink", x: 80, y: 140,
    }, 201)
    await req("POST", "/evolution/freeze", { nodeIds: [source.id, target.id] })
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: 1 }))
    }, project.id)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/canvas")
    await page.getByRole("button", { name: "冷藏室", exact: true }).click()
    const cryo = page.getByRole("region", { name: "冷藏室" })
    await cryo.getByRole("button", { name: "更多操作 · 冷藏源卡" }).click()
    await page.getByRole("menuitem", { name: "格式刷" }).click()
    await cryo.locator("[data-paint-bar]").waitFor()
    const paint = page.waitForRequest((r) => r.method() === "PATCH" && r.url().endsWith("/nodes/" + target.id))
    await cryo.locator(`[data-paint-target="${target.id}"]`).click()
    const request = await paint
    assert.equal(request.headers()["x-remy-scope"], "all")
    assert.equal((await req("GET", "/nodes/" + target.id)).node.cardColor, "teal")
    const undo = page.waitForResponse((r) => r.url().includes("/api/history/undo") && r.request().method() === "POST")
    await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z")
    const undone = await undo
    assert.ok(undone.ok())
    assert.equal(undone.request().headers()["x-remy-scope"] ?? undone.request().postDataJSON()?.scope ?? "all", "all")
    assert.equal((await req("GET", "/nodes/" + target.id)).node.cardColor, null)

    await page.getByRole("button", { name: "返回工作台导航" }).click()
    await page.getByTestId("rf__node-" + canvasCard.id).getByRole("button", { name: "格式刷 · 画布源卡" }).click()
    await page.locator("[data-paint-bar]").waitFor()
    await page.getByRole("button", { name: "后厨看板", exact: true }).click()
    await page.locator("[data-paint-bar]").waitFor({ state: "hidden" })
    await page.locator(`[data-value="${canvasCard.id}"]`).getByRole("button", { name: "格式刷 · 画布源卡" }).click()
    await page.locator("[data-paint-bar]").waitFor()
    await page.getByRole("button", { name: "菜品设计台", exact: true }).click()
    await page.locator("[data-paint-bar]").waitFor({ state: "hidden" })
  })

  it("窄屏冷藏室 Sheet 与固定详情属性窗启动格式刷后，首次 Esc 只退出格式刷", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "Esc项目", color: "violet" }, 201)
    const canvasCard = await req("POST", "/nodes", {
      nodeKind: "task", title: "详情源卡", projectId: project.id, cardColor: "blue", x: 120, y: 160,
    }, 201)
    const cryoCard = await req("POST", "/nodes", {
      nodeKind: "note", title: "窄屏冷藏卡", projectId: project.id, cardColor: "teal",
    }, 201)
    await req("POST", "/evolution/freeze", { nodeIds: [cryoCard.id] })
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: 1 }))
    }, project.id)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/canvas")
    await page.getByRole("button", { name: "打开工作台导航" }).click()
    await page.getByRole("button", { name: "冷藏室", exact: true }).click()
    const cryo = page.getByRole("region", { name: "冷藏室" })
    await cryo.waitFor()
    await cryo.getByRole("button", { name: "更多操作 · 窄屏冷藏卡" }).click()
    await page.getByRole("menuitem", { name: "格式刷" }).click()
    await cryo.locator("[data-paint-bar]").waitFor()
    await page.keyboard.press("Escape")
    await cryo.locator("[data-paint-bar]").waitFor({ state: "hidden" })
    await cryo.waitFor()
    await page.getByRole("button", { name: "关闭冷藏室" }).waitFor()

    await page.setViewportSize({ width: 1600, height: 960 })
    await page.goto("/canvas")
    await page.getByTestId("rf__node-" + canvasCard.id).locator(".flow-face").dblclick()
    const inspector = page.locator(".canvas-inspector")
    await inspector.waitFor()
    await inspector.getByRole("button", { name: "属性" }).click()
    const props = page.locator('[data-rail-pinned="true"]')
    await props.waitFor()
    await props.getByRole("button", { name: "格式刷" }).click()
    await page.locator("[data-paint-bar]").waitFor()
    await props.waitFor({ state: "hidden" })
    await page.keyboard.press("Escape")
    await page.locator("[data-paint-bar]").waitFor({ state: "hidden" })
    await inspector.waitFor()
  })
})
