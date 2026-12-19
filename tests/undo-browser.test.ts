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
    await checkPosition(item.id, 80, 80)
    const undone = page.waitForResponse("**/api/history/undo")
    await page.getByRole("button", { name: "撤销", exact: true }).click()
    await checkReplay(await undone, scope, session)
    await checkPosition(item.id, 300, 250)
    await replay(page, "Shift+Control+z", scope, session)
    await checkPosition(item.id, 80, 80)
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
    await checkTask("global_inbox", "clarify")
    const handle = { name: "拖动" + task.title, exact: true }
    const target = column("global_plan")
    await page.mouse.move(...(await center(column("global_inbox").getByRole("button", handle))))
    await page.mouse.down()
    await page.mouse.move(...(await center(target.locator(".lane"))), { steps: 12 })
    await target.getByRole("button", handle).waitFor()
    const moved = page.waitForResponse("**/api/board/moves")
    await page.mouse.up()
    const session = historySession(await moved, scope)
    await checkTask("global_plan", "plan")
    await replay(page, "Meta+z", scope, session)
    await checkTask("global_inbox", "clarify")
    await replay(page, "Shift+Meta+z", scope, session)
    await checkTask("global_plan", "plan")
  }

  it("全部项目看板拖动换列，撤销和重做同时恢复列和任务阶段", async (t) => {
    const app = await workbench(t)
    const task = await app.make("task", "准备复盘提纲")
    await app.page.goto("/board")
    await checkBoardMove(app, task, "all")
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
