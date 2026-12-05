import assert from "node:assert/strict"
import { once } from "node:events"
import { rmSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { after, before, describe, it, type TestContext } from "node:test"
import type { Canvas, LayoutPatch, Project } from "../packages/shared/src"
import { chromium, type Browser, type Locator, type Page } from "playwright"
import { root } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import { setup, snapshot, temp } from "./support"

/** Base UI Select: open the trigger by its label, then choose the option. */
async function pick(page: Page, label: string, option: string) {
  await page.getByLabel(label, { exact: true }).click()
  await page.getByRole("option", { name: option, exact: true }).click()
  await page.getByRole("listbox").waitFor({ state: "hidden" })
}
const shown = async (trigger: Locator) => (await trigger.innerText()).trim()

describe("8 · 浏览器工作台交互", () => {
  let dist: string, browser: Browser
  before(async () => {
    dist = temp()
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
    const api = setup(t, true)
    const server = listen(api.db, 0, dist)
    await once(server, "listening")
    const addr = server.address()
    assert.ok(addr && typeof addr !== "string")
    const baseURL = "http://127.0.0.1:" + addr.port
    const page = await browser.newPage({
      baseURL,
      viewport: { width: 1600, height: 960 },
    })
    page.setDefaultTimeout(8000)
    t.after(async () => {
      await page.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })
    return { ...api, page }
  }

  it("跨列预览后在标题处松手，顺序回到原状且移动请求为零", async (t) => {
    const { page, db } = await workbench(t)
    const writes: string[] = []
    page.on("request", (r) => {
      if (
        r.method() === "POST" &&
        new URL(r.url()).pathname === "/api/board/moves"
      )
        writes.push(r.postData() ?? "")
    })
    await page.goto("/board")
    const board = page.locator('[data-slot="kanban"]')
    const handle = board.getByRole("button", {
      name: "拖动准备周五复盘提纲",
      exact: true,
    })
    await handle.waitFor()
    const lists = () =>
      board
        .locator('[data-slot="kanban-column"]')
        .evaluateAll((cols) =>
          cols.map((c) =>
            [...c.querySelectorAll('[data-slot="kanban-item"]')].map((n) =>
              n.getAttribute("data-value"),
            ),
          ),
        )
    const before = await lists(),
      database = snapshot(db)
    const target = board.locator('[data-value="global_plan"]')
    const point = async (locator: Locator) => {
      const box = await locator.boundingBox()
      assert.ok(box)
      return [box.x + box.width / 2, box.y + box.height / 2] as const
    }
    await page.mouse.move(...(await point(handle)))
    await page.mouse.down()
    await page.mouse.move(...(await point(target.locator(".lane"))), {
      steps: 12,
    })
    await target
      .getByRole("button", { name: "拖动准备周五复盘提纲", exact: true })
      .waitFor()
    await page.mouse.move(
      ...(await point(page.getByRole("heading", { name: "后厨看板" }))),
      { steps: 8 },
    )
    await page.mouse.up()
    await page.locator('[data-slot="kanban"][data-dragging="false"]').waitFor()
    assert.deepEqual(await lists(), before)
    assert.deepEqual(writes, [])
    assert.deepEqual(snapshot(db), database)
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
      const parent = inspector.getByRole("button", {
        name: "建立可复用的稿件结构（已归档）",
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
      await page.getByRole("button", { name: "工作台设置" }).click()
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

  it("看板跟随工作空间、可切回全部项目；左栏展开保留详情，执行浮窗使用需求所属项目", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left", navCollapsed: false })
    const projects = await req("GET", "/projects")
    const ugc = projects.find((p: Project) => p.name === "UGC 写作助手")
    const canvasRequests: string[] = []
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/canvas")
        canvasRequests.push(r.url())
    })
    await page.goto("/board")
    const space = page.getByLabel("切换工作空间", { exact: true }),
      filter = page.getByLabel("项目筛选", { exact: true })
    await pick(page, "切换工作空间", "无项目")
    await page
      .getByRole("button", { name: "准备周五复盘提纲", exact: true })
      .waitFor()
    assert.equal(await shown(filter), "无项目")
    await pick(page, "切换工作空间", ugc.name)
    await page
      .getByRole("button", { name: "整理三种开场样例", exact: true })
      .waitFor()
    assert.equal(await shown(filter), ugc.name)
    await pick(page, "切换工作空间", "无项目")
    await pick(page, "项目筛选", "全部项目")
    await page
      .getByRole("button", { name: "整理三种开场样例", exact: true })
      .click()
    const inspector = page.locator("aside.inspector")
    await inspector
      .getByRole("button", { name: "建立可复用的稿件结构" })
      .waitFor()
    assert.deepEqual(canvasRequests, [])
    await page.getByLabel("折叠浮栏").click()
    const expand = page.getByRole("button", { name: "展开工作台导航" })
    assert.equal(await expand.getAttribute("type"), "button")
    await expand.click()
    await inspector
      .getByRole("button", { name: "建立可复用的稿件结构" })
      .click()
    await inspector.getByRole("button", { name: "执行浮窗" }).click()
    const mini = page.getByLabel("需求执行浮窗")
    await mini
      .getByRole("button", { name: "整理三种开场样例", exact: true })
      .waitFor()
    assert.equal(await mini.locator('[data-slot="kanban-item"]').count(), 2)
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
    await inspector.getByRole("tablist").waitFor()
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
    await inspector.getByRole("tablist").waitFor()
    await page.keyboard.press("Escape")
    await inspector.waitFor({ state: "hidden" })

    await page.getByRole("button", { name: "工作台设置" }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByRole("button", { name: "重载示例" }).waitFor()
    await page.keyboard.press("Escape")
    await page.waitForSelector('[role="dialog"][data-ending-style]', { timeout: 300 })
    await dialog.waitFor({ state: "hidden" })

    await req("PATCH", "/settings", { theme: "dark" })
    await page.reload()
    await primary.waitFor()
    assert.deepEqual(await paint(), ["rgb(116, 84, 255)", "rgb(255, 255, 255)"])
  })

  it("MD 写入板输入后立即刷新内容仍在，并按二级标题批量转换为提案与 MD 矩形框", async (t) => {
    const { page, req } = await workbench(t)
    await page.setViewportSize({ width: 1024, height: 640 })
    const ugc = (await req("GET", "/projects")).find(
      (p: Project) => p.name === "UGC 写作助手",
    )
    await page.goto("/canvas")
    await page.getByRole("heading", { name: "菜单设计台" }).waitFor()
    await page.keyboard.press("Control+j")
    const pad = page.getByRole("complementary", { name: "MD 写入板" })
    const editor = pad.getByLabel("草稿正文")
    await editor.waitFor()
    const original = await editor.inputValue()
    assert.match(original, /## 新手最怕的第一句话/)
    await editor.fill(original + "\n\n刷新前的临时想法")
    await page.reload()
    await page.getByRole("heading", { name: "菜单设计台" }).waitFor()
    await page.keyboard.press("Control+j")
    await editor.waitFor()
    assert.match(await editor.inputValue(), /刷新前的临时想法/)
    await pad.getByRole("status").filter({ hasText: "已同步" }).waitFor()
    const synced = await req("GET", "/drafts/seed_draft_1")
    assert.match(synced.bodyMd, /刷新前的临时想法/)

    await pad.getByRole("button", { name: "转换为节点" }).click()
    const dialog = page.getByRole("dialog", { name: "转换为节点" })
    await dialog.getByRole("button", { name: "创建 3 个提案" }).click()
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
    await pad.getByText("已转换为 3 个提案").waitFor()
  })

  it("看板卡片回菜单设计台定位，画布 Task 卡去后厨看板并按需求聚焦", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left" })
    const board = await req("GET", "/board?track=global&filter=all")
    const task = board.tasks.find(
      (n: { title: string }) => n.title === "整理三种开场样例",
    )
    await page.goto("/board")
    await page
      .locator('[data-slot="kanban-item"]')
      .filter({ hasText: "整理三种开场样例" })
      .getByRole("button", { name: "回菜单设计台定位" })
      .click()
    await page.getByRole("heading", { name: "菜单设计台" }).waitFor()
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
    await page.getByRole("button", { name: "退出聚焦" }).click()
    await page.getByText("正在聚焦").waitFor({ state: "hidden" })
  })
})
