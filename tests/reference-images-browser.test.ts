import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it, type TestContext } from "node:test"
import { chromium, type Browser, type Locator, type Page } from "playwright"
import type { CanvasImage, WorkNode } from "../packages/shared/src"
import { root } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import { fileSetup, png } from "./support"

const web = join(root, "apps/web")
const samples = ["plan", "testing"].map((name) => readFileSync(join(web, "public/scenes/stage", name + ".png")))
const vite = createRequire(join(web, "package.json"))("vite")
const button = (area: Page | Locator, name: string) => area.getByRole("button", { name, exact: true })
const imageIds = (node: WorkNode) => node.images?.map((image) => image.id) ?? []

async function pasteImage(target: Locator) {
  return target.evaluate((element, bytes) => {
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([new Uint8Array(bytes)], "a.png", { type: "image/png" }))
    return !element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }))
  }, Array.from(png))
}

async function choose(page: Page, area: Page | Locator, ids: string[]) {
  await button(area, "选择参考图").click()
  const picker = page.getByRole("dialog", { name: "选择参考图" })
  for (const id of ids) await picker.locator(`[data-image-id="${id}"]`).getByText("选择", { exact: true }).click()
  await button(picker, "确认选择").click()
  await picker.waitFor({ state: "hidden" })
}

async function shot(page: Page, name: string) {
  if (process.env.REMY_EDITOR_SHOTS)
    await page.screenshot({ path: join(process.env.REMY_EDITOR_SHOTS, name + ".png"), animations: "disabled" })
}

describe("画布图片与需求编号", () => {
  let browser: Browser
  let cacheDir: string
  before(async () => {
    cacheDir = mkdtempSync(join(tmpdir(), "remy-reference-test-"))
    browser = await chromium.launch()
  })
  after(async () => {
    await browser?.close()
    rmSync(cacheDir, { recursive: true, force: true })
  })

  async function workbench(t: TestContext) {
    let api: ReturnType<typeof listen>
    const frontend = createServer()
    const errors: string[] = []
    let server: Awaited<ReturnType<typeof vite.createServer>>
    let page: Page
    // Stop page refreshes before fileSetup closes its database.
    t.after(async () => {
      await page?.close()
      await server?.close()
      if (frontend.listening) await new Promise<void>((done) => frontend.close(() => done()))
      if (api?.listening) await new Promise<void>((done) => api.close(() => done()))
      assert.deepEqual(errors, [])
    })
    const fixture = fileSetup(t)
    api = listen(fixture.db, 0)
    await once(api, "listening")
    const address = api.address()
    assert.ok(address && typeof address !== "string")
    const target = "http://127.0.0.1:" + address.port
    server = await vite.createServer({
      root: web, cacheDir: join(cacheDir, "node_modules/.vite"), logLevel: "error",
      server: { middlewareMode: true, hmr: { server: frontend }, watch: null, proxy: { "/api": { target } } },
    })
    frontend.on("request", server.middlewares).listen(0, "127.0.0.1")
    await once(frontend, "listening")
    const client = frontend.address()
    assert.ok(client && typeof client !== "string")
    page = await browser.newPage({
      baseURL: "http://127.0.0.1:" + client.port, viewport: { width: 1440, height: 920 }, reducedMotion: "reduce",
    })
    page.setDefaultTimeout(20000)
    page.on("pageerror", (error) => errors.push(error.message))
    const readNode = async (id: string): Promise<WorkNode> => (await fixture.req("GET", "/nodes/" + id)).node
    const readImages = async (space = "none"): Promise<CanvasImage[]> =>
      (await fixture.req("GET", "/canvas?space=" + space)).images ?? []
    const addImage = async (x: number, projectId: string | null = null): Promise<CanvasImage> => {
      const response = await fixture.upload(samples[x < 300 ? 0 : 1], { "content-type": "image/png" })
      const { url } = await response.json() as { url: string }
      return fixture.req("POST", "/canvas/images", { projectId, x, y: 390, url }, 201)
    }
    const tile = (id: string) => page.getByTestId("rf__node-" + id)
    const open = async () => {
      await page.goto("/canvas")
      await page.getByRole("region", { name: "菜品设计台画布" }).waitFor()
    }
    return { ...fixture, page, readImages, readNode, addImage, open, tile }
  }

  it("粘贴与多选逐张处理，失败可重试，拖动、删除和撤销重做持久化", async (t) => {
    const { page, readImages, open, tile } = await workbench(t)
    await open()
    const created = page.waitForResponse("**/api/canvas/images")
    assert.ok(await pasteImage(page.locator("body")))
    const a: CanvasImage = await (await created).json()
    const first = tile(a.id)
    await first.dblclick()
    const preview = page.getByRole("dialog", { name: "画布图片" })
    await preview.waitFor()
    assert.equal(await pasteImage(preview), false)
    await page.keyboard.press("Escape")
    await preview.waitFor({ state: "hidden" })
    await page.route("**/api/media", (route) => route.fulfill({
      status: 503, json: { error: { message: "暂时无法上传" } },
    }), { times: 1 })
    await button(page, "新建").click()
    const chooser = page.waitForEvent("filechooser")
    await page.getByRole("menuitem", { name: "图片", exact: true }).click()
    await (await chooser).setFiles(["b.png", "c.png"].map((name, index) => ({ name, buffer: samples[index], mimeType: "image/png" })))
    await page.getByText("暂时无法上传").waitFor()
    await page.getByRole("button", { name: /^重试 [bc]\.png$/ }).click()
    await page.locator(".react-flow__node-image").nth(2).waitFor()
    const images = await readImages()
    assert.equal(images.length, 3)
    assert.equal(new Set(images.map(({ x, y }) => x + "," + y)).size, 3)
    const box = (await first.boundingBox())!
    await page.mouse.move(box.x + 50, box.y + 40)
    await page.mouse.down()
    await page.mouse.move(box.x + 85, box.y + 130, { steps: 8 })
    const saved = page.waitForResponse("**/api/canvas/layout")
    await page.mouse.up()
    assert.ok((await saved).ok())
    const moved = (await readImages()).find((image) => image.id === a.id)!
    assert.ok(moved.x > a.x && moved.y > a.y)
    await first.click()
    await first.focus()
    await page.keyboard.press("Delete")
    const confirm = page.getByRole("alertdialog")
    await confirm.getByText(/已引用这些图片的需求/).waitFor()
    await button(confirm, "确认移除").click()
    await first.waitFor({ state: "detached" })
    await confirm.waitFor({ state: "hidden" })
    for (const redo of [false, true, false]) {
      await page.keyboard.press(redo ? "Control+Shift+z" : "Control+z")
      await first.waitFor({ state: redo ? "detached" : "visible" })
    }
    await page.reload()
    await first.waitFor()
    const position = await first.evaluate((element) => {
      const matrix = new DOMMatrix((element as HTMLElement).style.transform)
      return [matrix.e, matrix.f]
    })
    assert.ok(Math.abs(position[0] - moved.x) < 0.01 && Math.abs(position[1] - moved.y) < 0.01)
    await shot(page, "canvas-images")
  })

  it("新建选图、专注与普通编辑插入、正文插图、图号变更和版本冲突", async (t) => {
    const { page, open, addImage, req, readNode, readImages } = await workbench(t)
    const a = await addImage(50)
    const b = await addImage(350)
    await open()
    await button(page, "新建").click()
    await page.getByRole("menuitem", { name: "需求", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "新建需求" })
    const title = dialog.getByRole("textbox", { name: "标题" })
    await title.fill("两种布局")
    assert.equal(await pasteImage(title), false)
    await choose(page, dialog, [b.id, a.id])
    const created = page.waitForResponse("**/api/nodes")
    await button(dialog, "创建").click()
    const node: WorkNode = await (await created).json()
    assert.deepEqual(imageIds(node), [b.id, a.id])
    const panel = page.locator(".inspector-frame")
    const body = panel.getByLabel("Markdown 正文")
    await body.fill("沿用的导航，参考图1。")
    await body.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 2))
    await button(panel, "插入图 2").click()
    assert.equal(await body.inputValue(), "沿用图 2的导航，参考图1。")
    assert.ok(await body.evaluate((el: HTMLTextAreaElement) => el === document.activeElement && el.selectionStart === 5))
    await button(panel, "专注编辑").click()
    const editor = page.getByRole("dialog", { name: "专注编辑" })
    const field = editor.getByLabel("Markdown 正文")
    await field.waitFor()
    await button(editor, "插入图 1").click()
    assert.equal(await field.inputValue(), "沿用图 2图 1的导航，参考图1。")
    const ime = await page.context().newCDPSession(page)
    await ime.send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 })
    assert.ok(await button(editor, "插入图 1").isDisabled())
    await ime.send("Input.insertText", { text: "中" })
    await ime.detach()
    await field.fill("对照图2和图 1。\n\n`图 3`\n\n~~~\n图4\n~~~\n\n![图 5](" + a.url + ")")
    await field.press("Control+End")
    assert.ok(await pasteImage(field))
    await editor.getByText("已插入图片 · 查看预览").waitFor()
    let text = await field.inputValue()
    assert.match(text, /!\[a\]\(\/api\/media\//)
    assert.equal((await readImages()).length, 2)
    await button(editor, "预览").click()
    const preview = editor.getByRole("region", { name: "Markdown 预览" })
    await preview.getByText("正文引用 图 1、图 2", { exact: true }).waitFor()
    assert.equal(await preview.getByText(/没有对应图片/).count(), 0)
    assert.ok(await pasteImage(preview))
    await preview.getByRole("img", { name: "a", exact: true }).nth(1).waitFor()
    await button(editor, "写作").click()
    text = await field.inputValue()
    assert.equal((await readImages()).length, 2)
    await button(editor, "管理参考图").click()
    const picker = page.getByRole("dialog", { name: "选择参考图" })
    await button(picker, "上移图 2").click()
    await button(picker, "确认选择").click()
    const review = page.getByRole("alertdialog")
    await review.getByText("图 2 → 图 1").waitFor()
    await review.getByText("受影响的引用 图 1、图 2").waitFor()
    await shot(page, "reference-reorder")
    await button(review, "确认变更").click()
    await picker.waitFor({ state: "hidden" })
    await editor.getByText("已保存", { exact: true }).waitFor()
    const saved = await readNode(node.id)
    assert.deepEqual(imageIds(saved), [a.id, b.id])
    assert.equal(saved.bodyMd, text)
    await page.keyboard.press("Escape")
    await editor.waitFor({ state: "hidden" })
    await req("PATCH", "/nodes/" + node.id, { bodyMd: "远端正文", expectedBodyRevision: saved.bodyRevision })
    await button(panel, "管理参考图").click()
    await button(picker, "解除关联图 1").click()
    await button(picker, "确认选择").click()
    await review.getByText("没有对应图片 图 2").waitFor()
    await button(review, "确认变更").click()
    await panel.getByText("草稿有冲突").waitFor()
    assert.equal(await body.inputValue(), text)
    assert.deepEqual(await panel.locator("[data-reference-id]").evaluateAll((els) => els.map((el) => el.getAttribute("data-reference-id"))), [b.id])
    await button(panel, "用我的草稿覆盖").click()
    await panel.getByText("已保存", { exact: true }).waitFor()
    assert.deepEqual(imageIds(await readNode(node.id)), [b.id])
    await button(panel, "管理参考图").click()
    await button(picker, "解除关联图 1").click()
    await button(picker, "确认选择").click()
    const clear = page.waitForResponse((response) => response.url().endsWith("/nodes/" + node.id) &&
      response.request().method() === "PATCH")
    await button(review, "确认变更").click()
    const cleared = await clear
    assert.deepEqual(cleared.request().postDataJSON().imageIds, [])
    await panel.getByText("已保存", { exact: true }).waitFor()
    assert.deepEqual(imageIds(await readNode(node.id)), [])
  })

  it("复制需求跳过已归档的首图，提示核对副本图号且保留正文", async (t) => {
    const { page, open, req, addImage, tile } = await workbench(t)
    const first = await addImage(40)
    const second = await addImage(330)
    const bodyMd = "沿用图 2 的导航"
    const original = await req("POST", "/nodes", {
      nodeKind: "requirement", title: "界面", bodyMd, imageIds: [first.id, second.id], x: 40, y: 60,
    }, 201)
    await req("POST", "/canvas/delete", { space: "none", nodeIds: [], edgeIds: [], imageIds: [first.id] })
    await open()
    await tile(original.id).click()
    const copied = page.waitForResponse("**/api/nodes/*/duplicate")
    await button(page.locator(".selection-tray"), "复制").click()
    const copy = await (await copied).json()
    await page.getByText(/请核对副本中的图号/).waitFor()
    assert.deepEqual(imageIds(copy), [second.id])
    assert.equal(copy.bodyMd, bodyMd)
  })

  it("单议题、提案和多来源合并可独立选图，画布归档后保留原关联", async (t) => {
    const { page, open, req, addImage, readNode, tile } = await workbench(t)
    const a = await addImage(40)
    const b = await addImage(330)
    const topics: WorkNode[] = []
    for (const [i, nodeKind] of ["idea", "proposal", "idea", "proposal"].entries()) {
      topics.push(await req("POST", "/nodes", {
        nodeKind, title: "条目" + i, x: 40 + i * 330, y: 60,
        bodyMd: i === 2 ? "沿用图 1" : i === 3 ? "对照图2" : "",
      }, 201))
    }
    await open()
    const tray = page.locator(".selection-tray")
    for (const [index, topic] of topics.slice(0, 2).entries()) {
      await tile(topic.id).click()
      await button(tray, "转为需求").click()
      const picker = page.getByRole("dialog", { name: "转为需求" })
      const order = index ? [a.id, b.id] : [b.id, a.id]
      for (const id of order) await picker.locator(`[data-image-id="${id}"]`).getByText("选择", { exact: true }).click()
      await button(picker, "确认转换").click()
      await tile(topic.id).locator('[data-kind="requirement"]').waitFor()
      assert.deepEqual(imageIds(await readNode(topic.id)), order)
    }
    await tile(topics[2].id).click()
    await tile(topics[3].id).click({ modifiers: ["Shift"] })
    await button(tray, "合并为需求").click()
    const merge = page.getByRole("dialog", { name: "合并为需求" })
    await merge.getByLabel("标题").fill("保留来源")
    await choose(page, merge, [a.id, b.id])
    await button(merge, "管理参考图").click()
    const mergePicker = page.getByRole("dialog", { name: "选择参考图" })
    await button(mergePicker, "解除关联图 2").click()
    await button(mergePicker, "确认选择").click()
    const review = page.getByRole("alertdialog")
    await review.getByText("没有对应图片 图 2").waitFor()
    await button(review, "确认变更").click()
    await mergePicker.waitFor({ state: "hidden" })
    const merged = page.waitForResponse("**/api/evolution/merge")
    await button(merge, "确认合并").click()
    const result: WorkNode = await (await merged).json()
    assert.deepEqual(imageIds(result), [a.id])
    assert.match(result.bodyMd, /对照图2/)
    const panel = page.locator(".inspector-frame")
    await button(panel, "关闭详情").click()
    await panel.waitFor({ state: "hidden" })
    await tile(a.id).click()
    await button(tray, "移除图片").click()
    await button(page, "确认移除").click()
    await tile(a.id).waitFor({ state: "detached" })
    await tile(topics[0].id).dblclick()
    await panel.getByText("已从画布移除").waitFor()
    await button(panel, "放大图 2").click()
    const preview = page.getByRole("dialog", { name: "图 2" })
    await preview.getByText(/已从画布移除/).waitFor()
    await page.keyboard.press("Escape")
    await preview.waitFor({ state: "hidden" })
    await button(panel, "管理参考图").click()
    const picker = page.getByRole("dialog", { name: "选择参考图" })
    await picker.locator(`[data-image-id="${b.id}"]`).waitFor()
    assert.equal(await picker.locator(`[data-image-id="${a.id}"]`).count(), 0)
    await button(picker, "解除关联图 2").click()
    await button(picker, "确认选择").click()
    await page.getByText("移除后无法重新关联").waitFor()
    await button(page, "返回修改").click()
    await button(picker, "取消").click()
    await picker.waitFor({ state: "hidden" })
    assert.deepEqual(imageIds(await readNode(topics[0].id)), [b.id, a.id])
  })

  it("草稿转换按目标空间选图，整篇和树形只给父需求，批量逐项选择", async (t) => {
    const { page, open, req, addImage, readImages } = await workbench(t)
    const project = await req("POST", "/projects", { name: "新版布局" }, 201)
    const a = await addImage(40, project.id)
    const b = await addImage(360, project.id)
    const other = await addImage(40)
    await open()
    await page.keyboard.press("Control+j")
    const pad = page.getByRole("complementary", { name: "草稿簿" })
    const dialog = page.getByRole("dialog", { name: "转换为节点" })
    const target = dialog.getByRole("combobox", { name: "转换目标工作空间" })
    const switchTo = async (name: string) => {
      await target.click()
      await page.getByRole("option", { name, exact: true }).click()
    }
    for (const [mode, label] of [["整篇转换", "1 个需求"], ["需求 + 子 Task", "1 个需求和 2 个子 Task"], ["多条需求", "2 个需求"]]) {
      await pad.getByLabel("草稿标题").fill("方案" + mode)
      const body = pad.getByLabel("草稿正文")
      await body.fill("## 导航\n图1\n\n## 表单\n图2")
      assert.equal(await pasteImage(body), false)
      await button(pad, "转换为节点").click()
      await dialog.getByRole("radio", { name: "需求", exact: true }).check()
      await button(dialog, mode).click()
      if (mode === "多条需求") {
        const fields = dialog.getByRole("group", { name: "参考图" })
        await choose(page, fields.nth(0), [a.id])
        await choose(page, fields.nth(1), [b.id, a.id])
        await shot(page, "batch-requirements")
      } else {
        await choose(page, dialog, [b.id, a.id])
        if (mode === "整篇转换") {
          await switchTo("无项目")
          await button(dialog, "选择参考图").click()
          const picker = page.getByRole("dialog", { name: "选择参考图" })
          await picker.locator(`[data-image-id="${other.id}"]`).waitFor()
          assert.equal(await picker.locator("[data-image-id]").count(), 1)
          await button(picker, "取消").click()
          await switchTo(project.name)
          await choose(page, dialog, [b.id, a.id])
        }
      }
      await dialog.getByRole("checkbox", { name: "完成后定位" }).uncheck()
      const converted = page.waitForResponse("**/api/drafts/*/convert")
      await button(dialog, "生成 " + label).click()
      const response = await converted
      const payload = response.request().postDataJSON()
      assert.ok(response.ok(), await response.text())
      const { created } = await response.json()
      if (mode === "多条需求") {
        assert.equal(payload.imageIds, undefined)
        assert.deepEqual(created.map(imageIds), [[a.id], [b.id, a.id]])
      } else {
        assert.deepEqual(payload.imageIds, [b.id, a.id])
        assert.ok(payload.items.every((item: { imageIds?: string[] }) => item.imageIds === undefined))
        assert.deepEqual(imageIds(created[0]), [b.id, a.id])
        assert.ok(created.slice(1).every((node: WorkNode) => !node.images?.length && node.nodeKind === "task"))
      }
      await dialog.waitFor({ state: "hidden" })
      await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('[aria-label="草稿正文"]')?.value === "")
    }
    assert.equal((await readImages(project.id)).length, 2)
  })

  it("上传途中切换空间，图片仍落在原画布，看板粘贴不创建图片", async (t) => {
    const { page, open, req, readImages } = await workbench(t)
    const project = await req("POST", "/projects", { name: "原空间" }, 201)
    await open()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    await page.route("**/api/media", async (route) => {
      await gate
      await route.continue()
    })
    const created = page.waitForResponse("**/api/canvas/images")
    assert.ok(await pasteImage(page.locator("body")))
    await page.getByRole("combobox", { name: "切换工作空间" }).click()
    await page.getByRole("option", { name: "无项目", exact: true }).click()
    await page.waitForFunction(() => localStorage.getItem("remy.space") === "none")
    release()
    const response = await created
    assert.ok(response.ok())
    assert.equal(response.request().headers()["x-remy-scope"], project.id)
    assert.equal((await readImages(project.id)).length, 1)
    assert.deepEqual(await readImages(), [])
    await page.goto("/board")
    await page.getByRole("heading", { name: "后厨看板" }).waitFor()
    assert.equal(await pasteImage(page.locator("body")), false)
  })

  it("无图空间保留直接转换，窄屏可补图、重试和取消选图", async (t) => {
    const { page, open, make, tile, readNode, readImages, req } = await workbench(t)
    await req("PATCH", "/settings", { theme: "dark" })
    const topic = await make("proposal", "窄屏方案")
    await open()
    await tile(topic.id).click()
    const tray = page.locator(".selection-tray")
    await button(tray, "转为需求").click()
    await tile(topic.id).locator('[data-kind="requirement"]').waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    await tile(topic.id).dblclick()
    const panel = page.locator(".inspector-frame")
    await button(panel, "选择参考图").waitFor()
    await page.route("**/api/canvas?space=none", (route) => route.fulfill({
      status: 503, json: { error: { message: "暂时离线" } },
    }), { times: 1 })
    await button(panel, "选择参考图").click()
    const picker = page.getByRole("dialog", { name: "选择参考图" })
    await picker.getByText("暂时离线").waitFor()
    await button(picker, "重试").click()
    await picker.getByText("画布里还没有图片").waitFor()
    const chooser = page.waitForEvent("filechooser")
    await button(picker, "添加到画布").click()
    await (await chooser).setFiles({ name: "a.png", buffer: samples[0], mimeType: "image/png" })
    await button(picker, "选择画布图片 1").click()
    await shot(page, "reference-mobile")
    assert.ok(await picker.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await page.keyboard.press("Control+j")
    await page.keyboard.press("Backspace")
    await page.keyboard.press("Escape")
    await picker.waitFor({ state: "hidden" })
    assert.ok(await panel.isVisible())
    assert.equal((await readImages()).length, 1)
    assert.deepEqual(imageIds(await readNode(topic.id)), [])
    assert.equal(await page.getByLabel("草稿正文").count(), 0)
  })

  it("图片与卡片混合框选后可以一起用方向键移动、删除和撤销", async (t) => {
    const { page, req, open, tile, addImage, readImages, readNode } = await workbench(t)
    const image = await addImage(40)
    const note = await req("POST", "/nodes", { title: "参考", nodeKind: "note", x: 350, y: 390 }, 201)
    await open()
    const picture = tile(image.id)
    const card = tile(note.id)
    await picture.waitFor()
    await card.waitFor()
    const left = (await picture.boundingBox())!
    const right = (await card.boundingBox())!
    await page.mouse.move(left.x - 16, left.y - 16)
    await page.mouse.down()
    await page.mouse.move(right.x + right.width + 12, left.y + left.height + 16, { steps: 10 })
    await page.mouse.up()
    await page.getByText("已选 1 张卡片、1 张图片").waitFor()
    await picture.focus()
    const layout = page.waitForResponse("**/api/canvas/layout")
    await page.keyboard.press("ArrowRight")
    const saved = await layout
    assert.ok(saved.ok())
    assert.equal(saved.request().postDataJSON().images[0].id, image.id)
    assert.equal(saved.request().postDataJSON().nodes[0].id, note.id)
    await page.keyboard.press("Backspace")
    await button(page, "确认删除").click()
    await picture.waitFor({ state: "detached" })
    await card.waitFor({ state: "detached" })
    await page.getByRole("alertdialog").waitFor({ state: "hidden" })
    await page.keyboard.press("Control+z")
    await picture.waitFor()
    await card.waitFor()
    assert.equal((await readImages())[0].x, (await readNode(note.id)).x - (note.x - image.x))
  })
})
