import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it, type TestContext } from "node:test"
import { chromium, type Browser, type BrowserContext, type Locator, type Page, type Response } from "playwright"
import { root } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import type { Canvas, WorkNode } from "../packages/shared/src"
import { setup } from "./support"

function historySession(response: Response, scope: string) {
  assert.ok(response.ok(), response.url() + " " + response.status())
  const headers = response.request().headers()
  assert.equal(headers["x-remy-scope"], scope)
  const session = headers["x-remy-session"]
  assert.match(session, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  assert.ok(response.headers()["x-remy-history"])
  return session
}

async function checkReplay(response: Response, scope: string, session: string) {
  assert.equal(historySession(response, scope), session)
  const request = response.request()
  assert.equal(request.method(), "POST")
  assert.ok(request.postDataJSON().id)
  const { label } = await response.json()
  assert.match(label, /\S/)
}

async function replay(page: Page, keys: string, scope: string, session: string) {
  const action = keys.includes("Shift") ? "redo" : "undo"
  const [response] = await Promise.all([
    page.waitForResponse("**/api/history/" + action),
    page.keyboard.press(keys),
  ])
  await checkReplay(response, scope, session)
}

async function openMoreMenu(page: Page) {
  const dock = page.getByRole("navigation", { name: "工作台导航" })
  await dock.getByRole("button", { name: "更多", exact: true }).click()
  return page.getByRole("menu")
}

async function checkMenu(page: Page, canUndo: boolean, canRedo: boolean) {
  const menu = await openMoreMenu(page)
  for (const [name, enabled] of [[/撤销/, canUndo], [/重做/, canRedo]] as const) {
    const item = menu.getByRole("menuitem", { name })
    await item.waitFor()
    assert.equal(await item.isEnabled(), enabled, String(name))
  }
  await page.keyboard.press("Escape")
  await menu.waitFor({ state: "hidden" })
}

async function clickHistory(page: Page, action: "undo" | "redo", label: string, scope: string, session: string) {
  const menu = await openMoreMenu(page)
  const name = (action === "undo" ? "撤销 " : "重做 ") + label
  const [response] = await Promise.all([
    page.waitForResponse("**/api/history/" + action),
    menu.getByRole("menuitem", { name }).click(),
  ])
  await checkReplay(response, scope, session)
  await menu.waitFor({ state: "hidden" })
}

async function changeCryo(page: Page, title: string, operation: "freeze" | "unfreeze") {
  const panel = page.getByRole("region", { name: "冷藏室" })
  const row = panel.getByRole("listitem").filter({ hasText: title })
  await row.getByRole("button", { name: "更多操作 · " + title }).click()
  const [saved] = await Promise.all([
    page.waitForResponse("**/api/evolution/" + operation),
    page.getByRole("menuitem", { name: operation === "freeze" ? "冻结" : "解冻", exact: true }).click(),
  ])
  await page.getByRole("menu").waitFor({ state: "hidden" })
  await row.getByText("已手动冻结").waitFor({ state: operation === "freeze" ? "visible" : "hidden" })
  return historySession(saved, "all")
}

async function createIdea(page: Page, title: string) {
  await page.getByRole("button", { name: "议题", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "新建议题" })
  await dialog.getByRole("textbox", { name: "标题", exact: true }).fill(title)
  const [saved] = await Promise.all([
    page.waitForResponse("**/api/nodes"),
    dialog.getByRole("button", { name: "创建", exact: true }).click(),
  ])
  const session = historySession(saved, "none")
  const node: WorkNode = await saved.json()
  await dialog.waitFor({ state: "hidden" })
  await page.getByTestId("rf__node-" + node.id).filter({ hasText: title }).waitFor()
  return { session, node }
}

describe("工作台撤销与重做", () => {
  let dist: string, browser: Browser
  before(async () => {
    dist = mkdtempSync(join(tmpdir(), "remy-undo-"))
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
    let context: BrowserContext, server: ReturnType<typeof listen>
    t.after(async () => {
      await context?.close()
      if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
    })
    const api = setup(t)
    server = listen(api.db, 0, dist)
    await once(server, "listening")
    const address = server.address()
    assert.ok(address && typeof address !== "string")
    context = await browser.newContext({
      baseURL: "http://127.0.0.1:" + address.port,
      viewport: { width: 1600, height: 960 },
      reducedMotion: "reduce",
    })
    context.setDefaultTimeout(8000)
    context.on("weberror", (event) => t.diagnostic(event.error().message))
    const page = await context.newPage()
    const readNode = async (id: string): Promise<WorkNode> => (await api.req("GET", "/nodes/" + id)).node
    const checkPosition = async (id: string, x: number, y: number) => {
      const saved = await readNode(id)
      assert.deepEqual([saved.x, saved.y], [x, y])
      await page.waitForFunction(({ id, x, y }) => {
        const tile = document.querySelector<HTMLElement>(`[data-id="${id}"]`)
        if (!tile) return false
        const matrix = new DOMMatrix(tile.style.transform)
        return matrix.e === x && matrix.f === y
      }, { id, x, y })
    }
    return { ...api, page, readNode, checkPosition }
  }

  it("设计台混选多张卡片和引用，焦点在页面时 Delete 一步删除、撤销及重做", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "混选" }, 201)
    const create = async (title: string, x: number, y: number) => req("POST", "/nodes", {
      nodeKind: "note", title, projectId: project.id, x, y,
    }, 201)
    const a = await create("甲", 150, 170), b = await create("乙", 760, 170)
    const c = await create("丙", 150, 480), d = await create("丁", 760, 480)
    const ref = await req("POST", "/edges", { sourceNodeId: c.id, targetNodeId: d.id }, 201)
    const first = page.getByTestId("rf__node-" + a.id)
    const second = page.getByTestId("rf__node-" + b.id)
    const edge = page.getByTestId("rf__edge-" + ref.id)
    await page.goto("/canvas?project=" + project.id)
    await edge.focus()
    await page.keyboard.press("Enter")
    await first.click({ modifiers: ["Shift"] })
    await second.click({ modifiers: ["Shift"] })
    await page.getByText("已选 2 张卡片").waitFor()
    await edge.locator(".kitchen-edge-flow").waitFor({ state: "attached" })
    await page.evaluate(() => (document.activeElement as HTMLElement).blur())
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true)
    const [saved] = await Promise.all([
      page.waitForResponse("**/api/canvas/delete"),
      page.keyboard.press("Delete"),
    ])
    const session = historySession(saved, project.id)
    const body = saved.request().postDataJSON()
    assert.deepEqual(new Set(body.nodeIds), new Set([a.id, b.id]))
    assert.deepEqual(body.edgeIds, [ref.id])
    const check = async (state: "attached" | "detached") => {
      for (const item of [first, second, edge]) await item.waitFor({ state })
      for (const item of [c, d]) await page.getByTestId("rf__node-" + item.id).waitFor()
      assert.equal(await page.getByRole("alertdialog").count(), 0)
    }
    await check("detached")
    await replay(page, "Control+z", project.id, session)
    await check("attached")
    await replay(page, "Control+Shift+z", project.id, session)
    await check("detached")
    await checkMenu(page, true, false)
  })

  it("框选擦过背景框只批删卡片，主动 Shift 混选才会一起删框", async (t) => {
    const { page, req, readNode } = await workbench(t)
    const frame = await req("POST", "/frames", { title: "保留分组", x: 350, y: 230, width: 830, height: 455 }, 201)
    const proposal = await req("POST", "/nodes", { nodeKind: "proposal", title: "提案", x: 440, y: 320 }, 201)
    const child = await req("POST", "/evolution/quick-task", { sourceId: proposal.id, title: "子任务" }, 201)
    await req("PATCH", "/canvas/layout", {
      space: "none", frames: [], nodes: [proposal, child].map((n, i) => ({
        id: n.id, frameId: frame.id, expectedLayoutRevision: n.layoutRevision, x: 440 + i * 360, y: 320,
      })),
    })
    await page.goto("/canvas")
    const box = page.getByTestId("rf__node-" + frame.id)
    const first = page.getByTestId("rf__node-" + proposal.id)
    const second = page.getByTestId("rf__node-" + child.id)
    const tray = page.locator(".selection-tray")
    for (const count of [1, 2]) {
      const a = (await first.boundingBox())!
      const end = (await (count === 1 ? first : second).boundingBox())!
      await page.mouse.move(a.x - 16, a.y - 16)
      await page.mouse.down()
      await page.mouse.move(end.x + 50, end.y + 24, { steps: 10 })
      await page.mouse.up()
      await tray.getByText("已选 " + count + " 张卡片", { exact: true }).waitFor()
      const [saved] = await Promise.all([
        page.waitForResponse("**/api/canvas/delete"),
        page.keyboard.press("Backspace"),
      ])
      const removed = await saved.json()
      assert.deepEqual(removed.frameIds, [])
      assert.deepEqual(removed.edgeIds, [])
      assert.deepEqual(removed.nodeIds.sort(), [proposal.id, child.id].slice(0, count).sort())
      await first.waitFor({ state: "detached" })
      assert.ok(await box.isVisible())
      if (count === 1) assert.equal((await readNode(child.id)).canvasFrameId, frame.id)
      await replay(page, "Meta+z", "none", historySession(saved, "none"))
      await first.waitFor()
      await second.waitFor()
    }
    await box.locator(".frame-handle").click()
    await first.click({ modifiers: ["Shift"] })
    await tray.getByText("已选 1 张卡片、1 个框").waitFor()
    const [removed] = await Promise.all([
      page.waitForResponse("**/api/canvas/delete"),
      page.keyboard.press("Delete"),
    ])
    assert.deepEqual(await removed.json(), { nodeIds: [proposal.id], frameIds: [frame.id], edgeIds: [] })
    assert.equal((await readNode(child.id)).canvasFrameId, null)
  })

  it("Delete 和 Backspace 可删演进线、矩形框、引用和卡片，编辑、浮层及拖动时受保护", async (t) => {
    const { page, req } = await workbench(t)
    const parent = await req("POST", "/nodes", { nodeKind: "requirement", title: "需求", x: 180, y: 160 }, 201)
    const task = await req("POST", "/requirements/" + parent.id + "/tasks", { title: "任务" }, 201)
    const note = await req("POST", "/nodes", { nodeKind: "note", title: "便签", x: 180, y: 520 }, 201)
    const ref = await req("POST", "/edges", { sourceNodeId: note.id, targetNodeId: task.id }, 201)
    const frame = await req("POST", "/frames", { title: "空框", x: 950, y: 160, width: 240, height: 180 }, 201)
    const canvas: Canvas = await req("GET", "/canvas?space=none")
    const edge = page.getByTestId("rf__edge-" + ref.id)
    const evolution = page.getByTestId("rf__edge-" + canvas.edges.find((e) => e.relation === "derive")!.id)
    const card = page.getByTestId("rf__node-" + note.id)
    const writes: string[] = []
    page.on("request", (request) => {
      if (request.url().endsWith("/api/canvas/delete")) writes.push(request.postData()!)
    })
    await page.goto("/canvas")
    const boxNode = page.getByTestId("rf__node-" + frame.id)
    await card.click()
    await card.press("Shift+Delete")
    await card.dispatchEvent("keydown", { key: "Delete", isComposing: true })
    await page.locator(".selection-tray").getByRole("button", { name: "归档", exact: true }).click()
    const dialog = page.getByRole("alertdialog")
    await dialog.waitFor()
    await page.keyboard.press("Delete")
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    await card.dblclick()
    const title = page.locator(".canvas-inspector").getByRole("textbox", { name: "标题", exact: true })
    await title.press("End")
    await title.press("Backspace")
    assert.equal(await title.inputValue(), "便")
    await page.getByLabel("关闭详情").click()
    const box = (await card.boundingBox())!
    await page.mouse.move(box.x + 40, box.y + 28)
    await page.mouse.down()
    await page.mouse.move(box.x + 76, box.y + 28, { steps: 4 })
    await page.locator('[data-fx-enabled][data-dragging="true"]').waitFor()
    await page.keyboard.press("Delete")
    const layout = page.waitForResponse("**/api/canvas/layout")
    await page.mouse.up()
    await layout
    assert.deepEqual(writes, [])
    const remove = async (item: Locator, key = "Backspace") => {
      const [saved] = await Promise.all([
        page.waitForResponse("**/api/canvas/delete"),
        page.keyboard.press(key),
      ])
      assert.equal(await page.getByRole("alertdialog").count(), 0)
      await item.waitFor({ state: "detached" })
      await replay(page, "Meta+z", "none", historySession(saved, "none"))
      await item.waitFor({ state: "attached" })
    }
    await boxNode.locator(".frame-handle").click()
    await remove(boxNode, "Delete")
    await evolution.focus()
    await page.keyboard.press("Enter")
    await evolution.locator(".kitchen-edge-flow").waitFor({ state: "attached" })
    await remove(evolution)
    await edge.focus()
    await page.keyboard.press("Enter")
    await edge.locator(".kitchen-edge-flow").waitFor({ state: "attached" })
    await remove(edge)
    await card.click()
    await remove(card)
    await evolution.waitFor({ state: "attached" })
    await page.getByTestId("rf__node-" + frame.id).waitFor()
    assert.equal(writes.length, 4)
  })

  it("卡片四边都可拖出和接收引用，刷新后线段仍落在原连接点", async (t) => {
    const { page, req } = await workbench(t)
    const create = (title: string, x: number, y: number) =>
      req("POST", "/nodes", { nodeKind: "note", title, x, y }, 201)
    const start = await create("中心", 500, 340)
    const targets = [
      ["left", "right", await create("左", 40, 340)],
      ["right", "left", await create("右", 960, 340)],
      ["top", "bottom", await create("上", 500, 80)],
      ["bottom", "top", await create("下", 500, 600)],
    ] as const
    await page.goto("/canvas")
    const handle = (id: string, side: string) =>
      page.getByTestId("rf__node-" + id).locator(`.react-flow__handle.source[data-handleid="${side}"]`)
    const position = async (id: string, side: string) => {
      const bounds = (await handle(id, side).boundingBox())!
      return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
    }
    for (const [sourceSide, targetSide, target] of targets) {
      const from = await position(start.id, sourceSide)
      const to = await position(target.id, targetSide)
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 10 })
      const [saved] = await Promise.all([page.waitForResponse("**/api/edges"), page.mouse.up()])
      assert.equal(saved.status(), 201)
      assert.deepEqual(saved.request().postDataJSON(), {
        sourceNodeId: start.id, targetNodeId: target.id, sourceSide, targetSide,
      })
      await page.getByTestId("rf__edge-" + (await saved.json()).id).waitFor({ state: "attached" })
    }
    await page.reload()
    const canvas: Canvas = await req("GET", "/canvas?space=none")
    assert.equal(canvas.edges.length, 4)
    for (const [sourceSide, targetSide, target] of targets) {
      const edge = canvas.edges.find((item) => item.targetNodeId === target.id)!
      assert.deepEqual([edge.sourceSide, edge.targetSide], [sourceSide, targetSide])
      const path = page.getByTestId("rf__edge-" + edge.id).locator(".react-flow__edge-path")
      const endpoints = await path.evaluate((el: SVGPathElement) =>
        [0, el.getTotalLength()].map((distance) => {
          const point = el.getPointAtLength(distance).matrixTransform(el.getScreenCTM()!)
          return { x: point.x, y: point.y }
        }))
      const expected = [await position(start.id, sourceSide), await position(target.id, targetSide)]
      endpoints.forEach(({ x, y }, index) =>
        assert.ok(Math.hypot(x - expected[index].x, y - expected[index].y) < 6, sourceSide + " → " + targetSide))
    }
  })

  it("工具栏和详情属性逐级转换原卡，保存正文和演进版本后使用新版本，回退不再请求旧主线", async (t) => {
    const { page, make, readNode } = await workbench(t)
    const card = await make("proposal", "待确认")
    const tile = page.getByTestId("rf__node-" + card.id)
    const tray = page.locator(".selection-tray")
    const panel = page.locator(".inspector-frame")
    const properties = page.locator(".detail-subpanel")
    const errors: string[] = []
    page.on("response", (res) => {
      if (res.status() >= 400 && res.url().includes("/api/")) errors.push(res.url())
    })
    const change = async (area: Locator, name: string, kind: string) => {
      const [response] = await Promise.all([
        page.waitForResponse("**/api/nodes/" + card.id + "/convert"),
        area.getByRole("button", { name, exact: true }).click(),
      ])
      assert.equal(response.status(), 200)
      assert.equal(response.headers()["x-remy-history"], undefined)
      await tile.locator(`[data-kind="${kind}"]`).waitFor()
      return response.request().postDataJSON()
    }
    await page.goto("/canvas")
    await tile.click()
    await change(tray, "转为需求", "requirement")
    await tile.dblclick()
    await panel.getByLabel("Markdown 正文").fill("刚输入的验收标准")
    await panel.getByRole("button", { name: "属性" }).click()
    await properties.getByLabel("演进版本").fill("v6")
    const input = await change(properties, "转为 Task", "task")
    assert.deepEqual(input, { fromKind: "requirement", toKind: "task", space: "none", expectedBodyRevision: 2 })
    await panel.getByRole("button", { name: "执行日志" }).waitFor()
    const task = await readNode(card.id)
    assert.deepEqual([task.bodyMd, task.targetVersion, task.stage], ["刚输入的验收标准", "v6", "clarify"])
    assert.equal(await panel.getByLabel("Markdown 正文").inputValue(), task.bodyMd)
    await panel.getByRole("button", { name: "属性" }).click()
    await change(properties, "转为需求", "requirement")
    await panel.getByRole("button", { name: "来源与子 Task" }).waitFor()
    await change(tray, "转为提案", "proposal")
    await panel.getByText("提案", { exact: true }).waitFor()
    assert.deepEqual(errors, [])
    await page.reload()
    await tile.locator('[data-kind="proposal"]').waitFor()
    assert.equal((await readNode(card.id)).bodyMd, task.bodyMd)
  })

  it("看板抽屉将 Task 转回需求后移出泳道，再转为 Task 恢复原主线", async (t) => {
    const { page, make, readNode } = await workbench(t)
    const task = await make("task", "独立工作")
    const tile = page.locator(`[data-slot=kanban-item][data-value="${task.id}"]`)
    const drawer = page.getByRole("complementary")
    const properties = page.locator(".detail-subpanel")
    const failures: string[] = []
    page.on("response", (res) => {
      if (res.status() >= 400 && res.url().includes("/api/")) failures.push(res.url())
    })
    await page.goto("/board")
    await tile.getByRole("button", { name: task.title, exact: true }).click()
    await drawer.getByRole("button", { name: "属性" }).click()
    await properties.getByRole("button", { name: "转为需求" }).click()
    await tile.waitFor({ state: "detached" })
    await drawer.getByRole("button", { name: "来源与子 Task" }).waitFor()
    assert.equal((await readNode(task.id)).streamId, null)
    await drawer.getByRole("button", { name: "属性" }).click()
    await properties.getByRole("button", { name: "转为 Task" }).click()
    await tile.locator('[data-stage="clarify"]').waitFor()
    await drawer.getByRole("button", { name: "执行日志" }).waitFor()
    assert.equal((await readNode(task.id)).streamId, task.streamId)
    assert.deepEqual(failures, [])
  })

  it("演进版本写入失败或正文冲突时保留草稿，转换请求不会发出", async (t) => {
    const { page, make, req, readNode } = await workbench(t)
    const card = await make("requirement", "有编辑的需求")
    const path = "/nodes/" + card.id
    const requests: string[] = []
    page.on("request", (request) => {
      if (request.url().endsWith(path + "/convert")) requests.push(request.url())
    })
    await page.goto("/canvas")
    await page.getByTestId("rf__node-" + card.id).dblclick()
    const panel = page.locator(".inspector-frame")
    const properties = page.locator(".detail-subpanel")
    const failVersion = "**/api" + path
    await page.route(failVersion, (route) => route.request().method() === "PATCH"
      ? route.fulfill({ status: 503, json: { error: { code: "busy", message: "版本保存失败" } } })
      : route.continue())
    await panel.getByRole("button", { name: "属性" }).click()
    await properties.getByLabel("演进版本").fill("v7")
    const convert = properties.getByRole("button", { name: "转为 Task" })
    await convert.click()
    await page.getByText("版本保存失败").first().waitFor()
    assert.equal(await properties.getByLabel("演进版本").inputValue(), "v7")
    await page.unroute(failVersion)
    await page.keyboard.press("Escape")
    await properties.waitFor({ state: "hidden" })
    await panel.getByLabel("Markdown 正文").fill("本地草稿")
    await req("PATCH", path, { bodyMd: "另一端的正文", expectedBodyRevision: 1 })
    await page.locator(".selection-tray").getByRole("button", { name: "转为 Task" }).click()
    await panel.getByText("另一处已更新正文").waitFor()
    await page.getByText("请先处理正文冲突，再转换卡片类型").waitFor()
    assert.equal(await panel.getByLabel("Markdown 正文").inputValue(), "本地草稿")
    assert.deepEqual(requests, [])
    const saved = await readNode(card.id)
    assert.deepEqual([saved.nodeKind, saved.bodyMd], ["requirement", "另一端的正文"])
  })

  it("立即撤销先保存待提交的微调，连续撤销重做后新操作清空重做，同一项目跨视图共享历史", async (t) => {
    const { page, req, checkPosition: checkNodePosition } = await workbench(t)
    const project = await req("POST", "/projects", { name: "微调测试" }, 201)
    const node: WorkNode = await req("POST", "/nodes", {
      nodeKind: "idea", title: "移动议题", projectId: project.id, x: 500, y: 250,
    }, 201)
    await page.goto("/canvas")
    const card = page.getByTestId("rf__node-" + node.id)
    const checkPosition = (x: number, y: number) => checkNodePosition(node.id, x, y)
    const writes: string[] = []
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname
      if (path === "/api/canvas/layout" || path.startsWith("/api/history/")) writes.push(path)
    })
    await card.click()
    await card.focus()
    const first = page.waitForResponse("**/api/canvas/layout")
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("ArrowRight")
    const session = historySession(await first, project.id)
    await checkPosition(510, 250)
    const press = (keys: string) => replay(page, keys, project.id, session)

    // 在 180ms 合并窗口内直接按撤销，不等第二次保存。
    await page.keyboard.press("ArrowDown")
    assert.deepEqual(writes, ["/api/canvas/layout"])
    await press("Meta+z")
    assert.deepEqual(writes, ["/api/canvas/layout", "/api/canvas/layout", "/api/history/undo"])
    await checkPosition(510, 250)
    await press("Control+z")
    await checkPosition(500, 250)
    await press("Shift+Meta+z")
    await checkPosition(510, 250)
    await press("Shift+Control+z")
    await checkPosition(510, 255)
    await press("Control+z")
    await checkPosition(510, 250)
    await checkMenu(page, true, true)

    await card.click()
    const changed = page.waitForResponse("**/api/canvas/layout")
    await card.press("ArrowLeft")
    assert.equal(historySession(await changed, project.id), session)
    await checkPosition(505, 250)
    await checkMenu(page, true, false)
    const beforeRedo = writes.length
    await page.keyboard.press("Shift+Control+z")
    const dock = page.getByRole("navigation", { name: "工作台导航" })
    await dock.getByRole("button", { name: "后厨看板" }).click()
    const filter = page.getByLabel("项目筛选")
    await filter.getByText("全部项目").waitFor()
    await checkMenu(page, false, false)
    assert.deepEqual(writes.slice(beforeRedo), [])
    await filter.click()
    await page.getByRole("option", { name: project.name }).click()
    await page.getByRole("listbox").waitFor({ state: "hidden" })
    await press("Meta+z")
    await dock.getByRole("button", { name: "菜品设计台" }).click()
    await checkPosition(510, 250)
  })

  async function openWithCryo(t: TestContext, view: "canvas" | "board") {
    const app = await workbench(t)
    const { page, req, make } = app
    const project = await req("POST", "/projects", { name: "项目 A" }, 201)
    const other = await req("POST", "/projects", { name: "项目 B" }, 201)
    const item: WorkNode = await req("POST", "/nodes", {
      nodeKind: view === "canvas" ? "idea" : "task", title: "甲卡", projectId: project.id, x: 300, y: 250,
    }, 201)
    const frozen: WorkNode = await make("idea", "乙卡", other.id)
    await page.goto("/" + view + "?project=" + project.id)
    await page.getByRole("button", { name: "冷藏室", exact: true }).click()
    const session = await changeCryo(page, frozen.title, "freeze")
    return { ...app, item, frozen, session, scope: project.id }
  }

  it("冷藏室冻结乙卡后，甲卡微调立即撤销、菜单重做和冷藏室解冻各用各的记录", async (t) => {
    const { page, item, frozen, session, scope, checkPosition, readNode } = await openWithCryo(t, "canvas")
    const card = page.getByTestId("rf__node-" + item.id)
    const replays: string[] = []
    page.on("request", (request) => {
      if (request.url().includes("/api/history/")) replays.push(request.headers()["x-remy-scope"])
    })
    await card.click()
    await card.focus()
    const moved = page.waitForResponse("**/api/canvas/layout")
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("ArrowRight")
    await replay(page, "Meta+z", scope, session)
    assert.equal(historySession(await moved, scope), session)
    await checkPosition(item.id, 300, 250)
    assert.equal((await readNode(frozen.id)).status, "snoozed")

    // 甲项目已没有可撤销的操作，不能转去撤销乙卡的冻结。
    await page.keyboard.press("Meta+z")
    await checkMenu(page, false, true)
    assert.deepEqual(replays, [scope])
    await clickHistory(page, "redo", "调整布局", scope, session)
    await checkPosition(item.id, 310, 250)
    assert.equal((await readNode(frozen.id)).status, "snoozed")

    assert.equal(await changeCryo(page, frozen.title, "unfreeze"), session)
    await replay(page, "Meta+z", "all", session)
    await page.getByText("已手动冻结", { exact: true }).waitFor()
    assert.equal((await readNode(frozen.id)).status, "snoozed")
    await clickHistory(page, "redo", "解冻节点", "all", session)
    assert.equal((await readNode(frozen.id)).status, "open")
    await checkPosition(item.id, 310, 250)
    await page.getByRole("button", { name: "返回工作台导航" }).click()
    await replay(page, "Meta+z", scope, session)
    await checkPosition(item.id, 300, 250)
    assert.equal((await readNode(frozen.id)).status, "open")
  })

  it("冷藏室旁的画布冻结和一键整理归当前项目，冷藏室搜索保留原生撤销", async (t) => {
    const { page, item, frozen, session, scope, checkPosition, readNode } = await openWithCryo(t, "canvas")
    const card = page.getByTestId("rf__node-" + item.id)
    await card.click()
    const tray = page.getByRole("group", { name: "画布选择操作" })
    const saved = page.waitForResponse("**/api/evolution/freeze")
    await tray.getByRole("button", { name: "冻结", exact: true }).click()
    assert.equal(historySession(await saved, scope), session)
    await tray.getByRole("button", { name: "解冻" }).waitFor()
    await replay(page, "Control+z", scope, session)
    assert.equal((await readNode(item.id)).status, "open")
    assert.equal((await readNode(frozen.id)).status, "snoozed")

    const search = page.getByRole("searchbox", { name: "搜索冷藏室" })
    await search.pressSequentially("x")
    await search.press("ControlOrMeta+z")
    assert.equal(await search.inputValue(), "")
    const arranged = page.waitForResponse("**/api/canvas/layout")
    await page.getByRole("button", { name: "一键整理", exact: true }).click()
    assert.equal(historySession(await arranged, scope), session)
    await checkPosition(item.id, 300, 260)
    const undone = page.waitForResponse("**/api/history/undo")
    await page.getByRole("button", { name: "撤销", exact: true }).click()
    await checkReplay(await undone, scope, session)
    await checkPosition(item.id, 300, 250)
    await replay(page, "Shift+Control+z", scope, session)
    await checkPosition(item.id, 300, 260)
    assert.equal((await readNode(frozen.id)).status, "snoozed")
  })

  it("在微调保存期间打开更多，等新记录到达再允许撤销", async (t) => {
    const { page, item, frozen, session, scope, checkPosition, readNode } = await openWithCryo(t, "canvas")
    const card = page.getByTestId("rf__node-" + item.id)
    await card.click()
    const first = page.waitForResponse("**/api/canvas/layout")
    await card.press("ArrowRight")
    assert.equal(historySession(await first, scope), session)
    await checkPosition(item.id, 305, 250)

    const release = Promise.withResolvers<void>()
    await page.route("**/api/canvas/layout", async (route) => {
      await release.promise
      await route.continue()
    })
    const second = page.waitForResponse("**/api/canvas/layout")
    try {
      await card.press("ArrowDown")
      const menu = await openMoreMenu(page)
      assert.ok(await menu.getByRole("menuitem", { name: /撤销/ }).isDisabled())
    } finally {
      release.resolve()
    }
    assert.equal(historySession(await second, scope), session)
    const undo = page.waitForResponse("**/api/history/undo")
    await page.getByRole("menuitem", { name: /撤销 调整布局/ }).click()
    await checkReplay(await undo, scope, session)
    await checkPosition(item.id, 305, 250)
    assert.equal((await readNode(frozen.id)).status, "snoozed")
  })

  it("撤销冷藏室冻结时保留画布里仍在保存的正文", async (t) => {
    const { page, item, frozen, session, scope, readNode } = await openWithCryo(t, "canvas")
    await page.getByTestId("rf__node-" + item.id).dblclick()
    const body = page.getByRole("textbox", { name: "Markdown 正文" })
    const text = "还在保存的甲项目正文"
    const release = Promise.withResolvers<void>()
    const path = "**/api/nodes/" + item.id
    await page.route(path, async (route) => {
      if (route.request().method() === "PATCH") await release.promise
      await route.continue()
    })
    try {
      const saving = page.waitForRequest((r) => r.method() === "PATCH" && r.url().endsWith("/nodes/" + item.id))
      await body.fill(text)
      await page.getByRole("button", { name: "更多操作 · " + frozen.title }).focus()
      assert.equal((await saving).headers()["x-remy-scope"], scope)
      await replay(page, "Meta+z", "all", session)
      await page.getByText("已手动冻结", { exact: true }).waitFor({ state: "hidden" })
      assert.equal((await readNode(frozen.id)).status, "open")
      assert.equal(await body.inputValue(), text)
    } finally {
      release.resolve()
    }
    await page.getByText("已保存", { exact: true }).waitFor()
    assert.equal((await readNode(item.id)).bodyMd, text)
  })

  it("无项目画布创建后，输入框和弹窗保留快捷键，页签独立，撤销后刷新仍为空", async (t) => {
    const { page, req } = await workbench(t)
    await page.goto("/canvas")
    const { session } = await createIdea(page, "临时议题")
    const replays: string[] = []
    page.on("request", (request) => {
      if (request.url().includes("/api/history/")) replays.push(request.url())
    })
    const inspector = page.locator(".canvas-inspector")
    await inspector.getByRole("textbox", { name: "标题", exact: true }).press("Control+z")
    await inspector.getByLabel("关闭详情").click()
    await page.getByRole("button", { name: "议题", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "新建议题" })
    const cancel = dialog.getByRole("button", { name: "取消" })
    await cancel.press("Meta+z")
    await cancel.click()
    await dialog.waitFor({ state: "hidden" })
    assert.deepEqual(replays, [])
    const other = await page.context().newPage()
    await other.goto("/canvas")
    await other.locator(".react-flow__node-tile").filter({ hasText: "临时议题" }).waitFor()
    await checkMenu(other, false, false)
    await page.bringToFront()
    await replay(page, "Control+z", "none", session)
    const empty = page.getByText("菜品设计台还是空的")
    await empty.waitFor()
    assert.equal(replays.length, 1)
    const canvas: Canvas = await req("GET", "/canvas?space=none")
    assert.deepEqual(canvas.nodes, [])
    await page.reload()
    await empty.waitFor()
    await other.bringToFront()
    assert.notEqual((await createIdea(other, "另一个页签")).session, session)
  })

  async function checkBoardMove(
    { page, readNode }: Awaited<ReturnType<typeof workbench>>,
    task: WorkNode,
    scope: string,
  ) {
    const column = (id: string) => page.locator(`[data-board-scroll] .board-lane[data-column-id="${id}"]`).first()
    const checkTask = async (id: string, stage: string) => {
      await column(id).locator(`[data-value="${task.id}"] [data-stage="${stage}"]`).waitFor()
      const saved = await readNode(task.id)
      assert.deepEqual([saved.globalBoardColumnId, saved.boardColumnId, saved.stage], [id, id, stage])
    }
    const center = async (locator: Locator) => {
      const box = await locator.boundingBox()
      assert.ok(box)
      return [box.x + box.width / 2, box.y + box.height / 2] as const
    }
    const source = task.globalBoardColumnId!
    await checkTask(source, task.stage!)
    const handle = { name: task.title, exact: true }
    const target = column("global_plan")
    await page.mouse.move(...(await center(column(source).getByRole("button", handle))))
    await page.mouse.down()
    await page.mouse.move(...(await center(target.locator(".lane"))), { steps: 12 })
    await target.getByRole("button", handle).waitFor()
    const moved = page.waitForResponse("**/api/board/moves")
    await page.mouse.up()
    const session = historySession(await moved, scope)
    await checkTask("global_plan", "plan")
    await replay(page, "Meta+z", scope, session)
    await checkTask(source, task.stage!)
    await replay(page, "Shift+Meta+z", scope, session)
    await checkTask("global_plan", "plan")
  }

  it("卡片边框独立调色，关闭再开启恢复 2 px 项目原色，撤销与刷新保留设置", async (t) => {
    const { page, req, make, readNode } = await workbench(t)
    const project = await req("POST", "/projects", { name: "原色", color: "#010203" }, 201)
    const task = await make("task", "检查边框", project.id)
    await req("PATCH", "/nodes/" + task.id, { cardColor: "pink", cardWash: "deeper" })
    await page.goto("/board")
    const card = page.locator(`[data-value="${task.id}"] .task-card`)
    const surface = () => card.evaluate((el) => {
      const { width, height } = el.getBoundingClientRect()
      return { width, height, fill: getComputedStyle(el).backgroundImage }
    })
    const border = (target = card) => target.evaluate((el) => {
      const style = getComputedStyle(el.querySelector(".signal-paint") ?? el, "::before")
      return [style.borderTopWidth, style.borderTopColor]
    })
    const before = await surface()
    assert.equal((await border())[0], "0px")
    await card.getByRole("button", { name: "卡片属性 · " + task.title }).click()
    const controls = page.getByRole("group", { name: "卡片边框" })
    const button = (name: string) => controls.getByRole("button", { name, exact: true })
    const patch = async (action: () => Promise<void>, expected: object) => {
      const [saved] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith("/nodes/" + task.id) && r.request().method() === "PATCH"),
        action(),
      ])
      assert.deepEqual(saved.request().postDataJSON(), expected)
      await controls.and(page.locator('[aria-busy="false"]')).waitFor()
      return historySession(saved, "all")
    }
    const enable = () => patch(() => button("开启边框").click(), { borderWidth: 2, borderColor: null })
    const session = await enable()
    assert.deepEqual(await border(), ["2px", "rgb(1, 2, 3)"])
    await page.route("**/api/nodes/" + task.id, (route) => route.fulfill({
      status: 409, json: { error: { code: "conflict", message: "未保存边框" } },
    }), { times: 1 })
    await button("边框 4 px").click()
    await controls.getByText("未保存边框").waitFor()
    assert.equal((await border())[0], "2px")
    await patch(() => button("重试").click(), { borderWidth: 4 })
    await patch(() => controls.getByRole("radio", { name: "边框 · 海蓝" }).click(), { borderColor: "blue" })
    assert.deepEqual(await border(), ["4px", "rgb(64, 122, 234)"])
    await patch(() => controls.getByRole("radio", { name: /跟随项目/ }).click(), { borderColor: null })
    assert.deepEqual(await border(), ["4px", "rgb(1, 2, 3)"])
    await patch(() => controls.getByLabel("自选边框颜色").fill("#00ff00"), { borderColor: "#00ff00" })
    assert.deepEqual(await border(), ["4px", "rgb(0, 255, 0)"])
    assert.deepEqual(await surface(), before)
    await patch(() => button("关闭边框").click(), { borderWidth: 0 })
    assert.equal((await border())[0], "0px")
    await enable()
    assert.deepEqual(await border(), ["2px", "rgb(1, 2, 3)"])
    await page.keyboard.press("Escape")
    await controls.waitFor({ state: "hidden" })
    await replay(page, "Control+z", "all", session)
    assert.equal((await readNode(task.id)).borderWidth, 0)
    await replay(page, "Control+Shift+z", "all", session)
    assert.equal((await readNode(task.id)).borderWidth, 2)
    await replay(page, "Control+z", "all", session)
    await replay(page, "Control+z", "all", session)
    await req("PATCH", "/settings", { theme: "dark" })
    await page.reload()
    await page.locator("html.dark").waitFor({ state: "attached" })
    assert.deepEqual(await border(), ["4px", "rgb(0, 255, 0)"])
    await page.goto("/canvas?project=" + project.id)
    const face = page.getByTestId("rf__node-" + task.id).locator(".flow-face")
    await face.click()
    assert.deepEqual(await border(face), ["4px", "rgb(0, 255, 0)"])
    assert.equal(await face.evaluate((el) => getComputedStyle(el).outlineOffset), "1px")
  })

  async function checkEmptyGap(button: Locator, expected: number) {
    const { gap, height } = await button.evaluate((el) => {
      const item = el.closest("[data-slot=kanban-item]")!
      const gap = item.nextElementSibling!.getBoundingClientRect().top - item.getBoundingClientRect().bottom
      return { gap, height: el.getBoundingClientRect().height }
    })
    assert.ok(Math.abs(gap - expected) < 0.1, `gap ${gap}, expected ${expected}`)
    assert.ok(Math.abs(height - gap) < 0.1, `button ${height}, gap ${gap}`)
  }

  async function checkDividerShape(button: Locator, zoom = 1) {
    const layout = await button.evaluate((el) => {
      const lane = el.closest(".board-lane")!.getBoundingClientRect()
      const item = el.closest("[data-slot=kanban-item]")!
      const card = item.querySelector(".task-card")!.getBoundingClientRect()
      const next = item.nextElementSibling!.querySelector(".task-card")!.getBoundingClientRect()
      const hit = el.getBoundingClientRect()
      const line = el.querySelector("span")!
      const bar = line.getBoundingClientRect()
      return {
        left: bar.left - lane.left, right: lane.right - bar.right, height: bar.height,
        above: bar.top - card.bottom, below: next.top - bar.bottom,
        gap: next.top - card.bottom, hitHeight: hit.height, top: hit.top - card.bottom,
        opacity: getComputedStyle(line).opacity, color: getComputedStyle(line).backgroundColor,
      }
    })
    for (const inset of [layout.left, layout.right]) assert.ok(Math.abs(inset - 20 * zoom) < 1, JSON.stringify(layout))
    for (const size of [layout.above, layout.below]) {
      assert.ok(Math.abs(size - 14 * zoom) < 0.1, JSON.stringify(layout))
    }
    assert.ok(Math.abs(layout.height - 8 * zoom) < 0.1, JSON.stringify(layout))
    assert.ok(Math.abs(layout.gap - 36 * zoom) < 0.1, JSON.stringify(layout))
    assert.equal(layout.opacity, "0.3")
    assert.ok(Math.abs(layout.top) < 0.1 && Math.abs(layout.gap - layout.hitHeight) < 0.1, JSON.stringify(layout))
    return layout.color
  }

  it("全局挡板可用鼠标和键盘增删、撤销和重做，筛选与同列排序只改变可见位置", async (t) => {
    const { page, req, make } = await workbench(t)
    const project = await req("POST", "/projects", { name: "界面调整", color: "blue" }, 201)
    const a = await make("task", "整理导航", project.id)
    const b = await make("task", "调整表单", project.id)
    const c = await make("task", "核对按钮", project.id)
    await req("PATCH", "/nodes/" + a.id, { cardColor: "pink" })
    await req("PATCH", "/nodes/" + b.id, { urgency: 6 })
    const read = () => req("GET", "/board?track=global&filter=all")
    const initial = await read()
    await page.goto("/board")
    const board = page.locator("[data-board-scroll]")
    const item = (id: string) => board.locator(`[data-slot=kanban-item][data-value="${id}"]`)
    const add = (id: string) => item(id).getByRole("button", { name: /^新增挡板/ })
    const remove = (id: string) => item(id).getByRole("button", { name: /^移除挡板/ })
    await add(a.id).hover()
    await add(a.id).locator("span").waitFor()
    await page.getByText("新增挡板", { exact: true }).waitFor()
    await checkEmptyGap(add(a.id), 8)
    assert.equal(await item(c.id).locator(".board-divider").count(), 0)
    const [added] = await Promise.all([page.waitForResponse("**/api/board/dividers"), add(a.id).click()])
    const session = historySession(added, "all")
    assert.deepEqual(added.request().postDataJSON(), {
      projectId: project.id, columnId: a.globalBoardColumnId, afterTaskId: a.id,
    })
    await remove(a.id).waitFor()
    assert.equal(await checkDividerShape(remove(a.id)), "rgb(59, 130, 246)")
    await checkEmptyGap(add(b.id), 8)
    await item(c.id).locator("button.task-title").press("Shift+Tab")
    await add(b.id).and(page.locator(":focus-visible")).waitFor()
    await page.keyboard.press("Space")
    await remove(b.id).and(page.locator(":focus")).waitFor()
    const [removed] = await Promise.all([page.waitForResponse("**/api/board/dividers/*"), page.keyboard.press("Enter")])
    assert.equal(historySession(removed, "all"), session)
    assert.equal(removed.request().method(), "DELETE")
    assert.deepEqual(removed.request().postDataJSON(), {})
    await add(b.id).waitFor()
    await checkEmptyGap(add(b.id), 8)
    await replay(page, "Control+z", "all", session)
    await remove(b.id).waitFor()
    await checkDividerShape(remove(b.id))
    const urgent = page.getByRole("button", { name: "S/P0/P1" })
    await urgent.click()
    await item(a.id).waitFor({ state: "detached" })
    await item(b.id).waitFor()
    assert.equal(await board.locator(".board-divider").count(), 0)
    await urgent.click()
    await remove(a.id).waitFor()
    await remove(b.id).waitFor()
    await replay(page, "Control+Shift+z", "all", session)
    await add(b.id).waitFor()
    await checkEmptyGap(add(b.id), 8)
    assert.deepEqual((await read()).tasks, initial.tasks)
    assert.equal(await board.locator("[data-slot=kanban-item]").count(), 3)

    // Reorder by the card title. The divider stays out of the drag targets.
    const reorder = async (key: "ArrowUp" | "ArrowDown", previousId: string) => {
      await item(a.id).locator("button.task-title").press("Space")
      await page.locator(".task-card[inert]").waitFor()
      await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
      await page.keyboard.press(key)
      await board.locator(`[data-value="${previousId}"] + [data-value="${a.id}"]`).waitFor()
      const [saved] = await Promise.all([page.waitForResponse("**/api/board/moves"), page.keyboard.press("Space")])
      assert.ok(saved.ok())
      await page.locator(".task-card[inert]").waitFor({ state: "detached" })
    }
    await reorder("ArrowDown", b.id)
    await remove(a.id).waitFor()
    await reorder("ArrowDown", c.id)
    assert.equal(await board.locator("[data-divider-id]").count(), 0)
    await reorder("ArrowUp", b.id)
    await remove(a.id).waitFor()
    await page.reload()
    await remove(a.id).waitFor()
    assert.equal(await board.locator("[data-divider-id]").count(), 1)
    assert.equal(await page.locator(".inspector-frame").count(), 0)
  })

  it("继承模板共用挡板，项目自定义列独立，深浅主题、密度和缩放保持泳道边距", async (t) => {
    const { page, req, make } = await workbench(t)
    const project = await req("POST", "/projects", { name: "移动端", color: "orange" }, 201)
    const a = await make("task", "核对首屏", project.id)
    for (let i = 0; i < 14; i++) await make("task", "后续检查 " + i, project.id)
    const item = page.locator(`[data-slot=kanban-item][data-value="${a.id}"]`)
    const add = item.getByRole("button", { name: /^新增挡板/ })
    const remove = item.getByRole("button", { name: /^移除挡板/ })
    await page.goto("/board")
    await add.click()
    await remove.waitFor()
    const globalId = await remove.getAttribute("data-divider-id")
    await page.goto("/board?project=" + project.id)
    await remove.waitFor()
    assert.equal(await remove.getAttribute("data-divider-id"), globalId)
    assert.equal(await checkDividerShape(remove), "rgb(249, 115, 22)")
    await req("PATCH", "/settings", { theme: "dark" })
    await req("PUT", "/projects/" + project.id + "/board-mode", { mode: "custom" })
    await page.reload()
    await add.waitFor()
    const [saved] = await Promise.all([page.waitForResponse("**/api/board/dividers"), add.press("Enter")])
    const session = historySession(saved, project.id)
    assert.notEqual(saved.request().postDataJSON().columnId, a.globalBoardColumnId)
    await remove.waitFor()
    assert.notEqual(await remove.getAttribute("data-divider-id"), globalId)
    await page.locator("html.dark").waitFor({ state: "attached" })
    assert.equal(await checkDividerShape(remove), "rgb(251, 146, 60)")
    await page.getByRole("button", { name: "尺寸", exact: true }).click()
    await page.getByRole("button", { name: "紧凑", exact: true }).click()
    assert.equal(await checkDividerShape(remove), "rgb(251, 146, 60)")
    await checkEmptyGap(page.getByRole("button", { name: /^新增挡板/ }).first(), 4)
    await page.getByRole("button", { name: "宽览", exact: true }).click()
    const zoom = page.getByRole("button", { name: "放大看板" })
    await zoom.click()
    await zoom.click()
    await checkDividerShape(remove, 1.2)
    await remove.click()
    await add.waitFor()
    await checkEmptyGap(add, 8 * 1.2)
    await replay(page, "Meta+z", project.id, session)
    await remove.waitFor()
    await checkDividerShape(remove, 1.2)
    await replay(page, "Shift+Meta+z", project.id, session)
    await add.waitFor()
    await checkEmptyGap(add, 8 * 1.2)
    await req("PATCH", "/projects/" + project.id, { color: "rose" })
    await page.goto("/board")
    await remove.waitFor()
    assert.equal(await remove.getAttribute("data-divider-id"), globalId)
    assert.equal(await checkDividerShape(remove, 1.2), "rgb(251, 113, 133)")
  })

  it("无项目挡板用默认色，拖卡离开原列后隐藏，撤销移列后恢复", async (t) => {
    const { page, make, req } = await workbench(t)
    const a = await make("task", "查资料")
    await make("task", "写提纲")
    const plan = await make("task", "拟定方案")
    await req("POST", "/board/moves", {
      view: { track: "global", filter: "none" }, taskId: plan.id,
      fromColumnId: plan.globalBoardColumnId, toColumnId: "global_plan", expectedStageRevision: plan.stageRevision,
    })
    await page.goto("/board?project=none")
    const item = page.locator(`[data-slot=kanban-item][data-value="${a.id}"]`)
    const add = item.getByRole("button", { name: /^新增挡板/ })
    const remove = item.getByRole("button", { name: /^移除挡板/ })
    const [added] = await Promise.all([page.waitForResponse("**/api/board/dividers"), add.click()])
    assert.equal(added.request().postDataJSON().projectId, null)
    await remove.waitFor()
    assert.equal(await checkDividerShape(remove), "rgb(100, 116, 139)")
    const target = page.locator('[data-column-id="global_plan"] .lane')
    await item.locator("button.task-title").hover()
    const box = (await target.boundingBox())!
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y + 20, { steps: 12 })
    await target.getByText(a.title, { exact: true }).waitFor()
    const [moved] = await Promise.all([page.waitForResponse("**/api/board/moves"), page.mouse.up()])
    const session = historySession(moved, "none")
    await add.waitFor()
    assert.equal(await page.locator("[data-divider-id]").count(), 0)
    await replay(page, "Meta+z", "none", session)
    await remove.waitFor()
    assert.equal(await item.locator(".task-card").getAttribute("data-stage"), "clarify")
  })

  it("保存挡板失败时保留原位操作，重试成功可撤销再重做", async (t) => {
    const { page, make } = await workbench(t)
    await make("task", "检查初稿")
    await make("task", "复查排版")
    await page.goto("/board")
    const gap = page.locator(".board-divider")
    await page.route("**/api/board/dividers", (route) => route.fulfill({
      status: 409, json: { error: { code: "conflict", message: "请重新核对泳道" } },
    }), { times: 1 })
    await gap.click()
    await page.getByText("请重新核对泳道").waitFor()
    assert.equal(await gap.getAttribute("data-divider-id"), null)
    const [saved] = await Promise.all([page.waitForResponse("**/api/board/dividers"), gap.click()])
    const session = historySession(saved, "all")
    const id = (await saved.json()).id
    const line = page.locator(`[data-divider-id="${id}"]`)
    await line.waitFor()
    await replay(page, "Control+z", "all", session)
    await line.waitFor({ state: "detached" })
    await replay(page, "Control+Shift+z", "all", session)
    await line.waitFor()
  })

  it("全部项目看板从执行中拖回方案中，撤销和重做同时恢复列和任务阶段", async (t) => {
    const app = await workbench(t)
    const task = await app.make("task", "准备复盘提纲")
    const coding = await app.req("POST", "/board/moves", {
      view: { track: "global", filter: "all" }, taskId: task.id,
      fromColumnId: task.globalBoardColumnId, toColumnId: "global_build", expectedStageRevision: task.stageRevision,
    })
    await app.page.goto("/board")
    await checkBoardMove(app, coding, "all")
  })

  it("项目看板与冷藏室并排时，拖动、菜单和键盘按各自范围回放", async (t) => {
    const app = await openWithCryo(t, "board")
    const { page, item, scope, frozen, readNode, session } = app
    await checkBoardMove(app, item, scope)
    assert.equal((await readNode(frozen.id)).status, "snoozed")
    await page.getByRole("button", { name: "更多操作 · " + frozen.title }).focus()
    await clickHistory(page, "undo", "冻结节点", "all", session)
    assert.equal((await readNode(frozen.id)).status, "open")
    assert.equal((await readNode(item.id)).stage, "plan")
    await page.getByRole("button", { name: "返回工作台导航" }).click()
    await clickHistory(page, "undo", "移动卡片", scope, session)
    assert.equal((await readNode(item.id)).stage, "clarify")
    assert.equal((await readNode(frozen.id)).status, "open")
  })

  it("在冷藏室预览中解冻任务，关窗回到触发按钮后可直接撤销和重做", async (t) => {
    const { page, req, make, readNode } = await workbench(t)
    const project = await req("POST", "/projects", { name: "任务预览" }, 201)
    const task = await make("task", "核对任务", project.id)
    await page.goto("/canvas?project=" + project.id)
    await page.getByRole("button", { name: "冷藏室", exact: true }).click()
    const session = await changeCryo(page, task.title, "freeze")
    const panel = page.getByRole("region", { name: "冷藏室" })
    const trigger = panel.getByRole("button", { name: "发送到 T3 · " + task.title })
    await trigger.click()
    const thawed = page.waitForResponse("**/api/evolution/unfreeze")
    await page.getByRole("button", { name: "解冻并核对" }).click()
    assert.equal(historySession(await thawed, "all"), session)
    await page.getByRole("dialog", { name: "需要配置 T3 项目" }).waitFor()
    await page.keyboard.press("Escape")
    await trigger.and(page.locator(":focus")).waitFor()
    await replay(page, "Meta+z", "all", session)
    assert.equal((await readNode(task.id)).status, "snoozed")
    await replay(page, "Shift+Meta+z", "all", session)
    assert.equal((await readNode(task.id)).status, "open")
  })

  it("从更多菜单撤销新建议题，再重做恢复原卡片", async (t) => {
    const { page, req } = await workbench(t)
    await page.goto("/canvas")
    const { session, node } = await createIdea(page, "菜单回放议题")
    const card = page.getByTestId("rf__node-" + node.id)

    await clickHistory(page, "undo", "新建议题", "none", session)
    await card.waitFor({ state: "detached" })
    await page.getByText("菜品设计台还是空的").waitFor()
    const empty: Canvas = await req("GET", "/canvas?space=none")
    assert.deepEqual(empty.nodes, [])

    await clickHistory(page, "redo", "新建议题", "none", session)
    await card.filter({ hasText: node.title }).waitFor()
    const restored: Canvas = await req("GET", "/canvas?space=none")
    assert.deepEqual(restored.nodes.map((n) => [n.id, n.title]), [[node.id, node.title]])
    await checkMenu(page, true, false)
  })
})
