import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { it } from "node:test"
import { chromium, type Locator } from "playwright"
import { root } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import { setup } from "./support"

async function capture(card: Locator, name: string) {
  const folder = process.env.REMY_ACTION_SHOTS
  if (folder) await card.screenshot({ path: join(folder, name + ".png"), animations: "disabled" })
}

it("画布和看板的编辑、T3 各自可点，键盘和触屏都能打开并取消预览", async (t) => {
  const dist = mkdtempSync(join(tmpdir(), "remy-task-actions-"))
  const web = join(root, "apps/web")
  const vite = createRequire(join(web, "package.json"))("vite")
  t.after(() => rmSync(dist, { recursive: true, force: true }))
  await vite.build({ root: web, logLevel: "silent", build: { outDir: dist } })
  const browser = await chromium.launch()
  const { db, req } = setup(t)
  const server = listen(db, 0, dist)
  t.after(async () => {
    await browser.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const baseURL = "http://127.0.0.1:" + address.port
  const project = await req("POST", "/projects", {
    name: "每周食谱 · 菜品设计与食材采购", t3ProjectId: "test-kitchen",
  }, 201)
  const task = await req("POST", "/nodes", {
    projectId: project.id, nodeKind: "task", cardColor: "info", x: 40, y: 200,
    title: "整理周五晚餐的采购清单", bodyMd: "核对这周的菜单，把番茄和罗勒留到当天买。",
  }, 201)
  const launchName = "发送到 T3 · " + task.title

  for (const touch of [false, true]) {
    const viewport = touch ? { width: 390, height: 844 } : { width: 1440, height: 900 }
    const page = await browser.newPage({
      baseURL, viewport, hasTouch: touch, deviceScaleFactor: 2, reducedMotion: "reduce",
      colorScheme: touch ? "dark" : "light",
    })
    page.setDefaultTimeout(8000)
    await page.addInitScript((id) => {
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: innerWidth > 768 ? 360 : 0, y: 0, zoom: 1 }))
    }, project.id)
    const writes: string[] = []
    await page.route("**/api/**", (route) => {
      const request = route.request()
      if (request.method() === "GET") return route.continue()
      writes.push(request.url())
      return route.abort()
    })
    const activate = (control: Locator) => touch ? control.tap() : control.click()
    const inspector = page.locator(".canvas-inspector, aside.inspector")
    const dialog = page.getByRole("dialog", { name: "确认派发到 T3" })
    const focus = page.locator(":focus")
    let canvasStyles: string[] | undefined
    let canvasInspector: string[][] | undefined

    for (const view of ["canvas", "board"]) {
      await page.goto("/" + view + "?project=" + project.id)
      const card = page.locator(view === "canvas" ? ".flow-tile" : "[data-slot=kanban-item] .task-card").filter({ hasText: task.title })
      const group = card.getByRole("group", { name: "任务操作 · " + task.title })
      const edit = group.getByRole("button", { name: "编辑", exact: true })
      const send = group.getByRole("button", { name: launchName })
      const more = group.getByRole("button", { name: "更多任务操作 · " + task.title })
      const navigate = group.getByRole("button", { name: view === "canvas" ? "去后厨看板" : "回菜品设计台定位" })
      await page.mouse.move(1, 1)
      await send.waitFor()
      const checkOpacity = async (expected: "0" | "1") => {
        const bar = card.locator(".task-actions").locator("..")
        await bar.evaluate(async (el) => {
          getComputedStyle(el).opacity
          await Promise.all(el.getAnimations().map((animation) => animation.finished))
        })
        assert.equal(await bar.evaluate((el) => getComputedStyle(el).opacity), expected)
      }
      await checkOpacity(touch ? "1" : "0")
      await card.hover()
      await checkOpacity("1")
      await page.evaluate(() => document.fonts.ready)
      assert.equal(await edit.getAttribute("aria-label"), "编辑")
      assert.equal(await send.innerText(), "T3")
      assert.equal(await send.getAttribute("title"), "发送到 T3 推进")
      assert.equal(await group.getByRole("button").count(), 4)
      assert.equal(await card.getByRole("button", { name: /设置卡片标记色/ }).count(), 0)
      const styles = await card.evaluate((el) => {
        const title = getComputedStyle(el.querySelector(".task-title")!)
        const dot = el.querySelector("[data-card-color]")
        return [title.fontSize, title.fontWeight, dot?.getAttribute("data-card-color") ?? ""]
      })
      assert.equal(styles[0], "14px")
      assert.ok(Number(styles[1]) >= 600)
      assert.equal(styles[2], "info")
      if (view === "canvas") canvasStyles = styles
      else assert.equal(styles[2], canvasStyles?.[2])
      assert.equal(await group.getByRole("button").count(), 4)
      for (const button of [navigate, edit, send, more]) {
        assert.ok(await button.isVisible())
        assert.ok(await button.isEnabled())
        assert.ok(await button.evaluate((el) => {
          const box = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        }), await button.getAttribute("aria-label") ?? view)
      }
      await capture(card, view + "-" + viewport.width)
      await page.mouse.move(1, 1)
      await checkOpacity(touch ? "1" : "0")
      await edit.focus()
      await page.keyboard.press("Shift+Tab")
      await navigate.and(focus).waitFor()
      await checkOpacity("1")
      if (touch) await more.tap()
      else await more.press("ArrowDown")
      const menu = page.getByRole("menu")
      await menu.getByRole("menuitem", { name: "冻结" }).waitFor()
      await menu.getByRole("menuitem", { name: "归档" }).waitFor()
      const changeColor = menu.getByRole("menuitem", { name: "改色" })
      if (touch) await changeColor.tap()
      else await changeColor.press("Enter")
      const color = page.getByRole("radio", { name: "天青" })
      await color.waitFor()
      assert.ok(await color.isChecked())
      if (!touch) await page.getByRole("radio").and(focus).waitFor()
      await page.keyboard.press("Escape")
      await color.waitFor({ state: "hidden" })
      await more.and(focus).waitFor()
      assert.equal(await inspector.count(), 0)
      assert.equal(await page.locator(".react-flow__node.selected").count(), 0)
      await activate(send)
      await dialog.getByText("test-kitchen").waitFor()
      assert.equal(await inspector.count(), 0)
      assert.equal(await page.locator(".react-flow__node.selected").count(), 0)
      await activate(dialog.getByRole("button", { name: "取消" }))
      await send.and(focus).waitFor()

      await activate(edit)
      assert.equal(await inspector.getByRole("textbox", { name: "标题", exact: true }).inputValue(), task.title)
      const frame = page.locator(".inspector-frame")
      await frame.getByRole("toolbar", { name: "详情操作" }).waitFor()
      await capture(frame, "details-" + view + "-" + viewport.width)
      const details = await frame.evaluate((el) =>
        [el, el.querySelector("[data-slot=frame]")!, el.querySelector("[data-slot=frame-panel]")!, el.querySelector(".detail-rail")!].map((item) => {
          const style = getComputedStyle(item)
          return [style.border, style.borderRadius, style.padding, style.boxShadow, style.backgroundColor]
        }))
      assert.notEqual(details[0][3], "none")
      if (view === "canvas") canvasInspector = details
      else {
        assert.deepEqual(details, canvasInspector)
        assert.equal((await frame.boundingBox())!.height, viewport.height - 24)
        if (!touch) {
          await page.getByRole("button", { name: "看板模板操作" }).click()
          await menu.getByRole("menuitem", { name: "新增泳道列" }).waitFor()
          await page.keyboard.press("Escape")
          await menu.waitFor({ state: "hidden" })
        }
      }
      assert.equal(await dialog.count(), 0)
      await page.keyboard.press("Escape")
      await inspector.waitFor({ state: "hidden" })
      await edit.and(focus).waitFor()
      await page.keyboard.press("Tab")
      await send.and(focus).waitFor()
      await page.keyboard.press("Space")
      await dialog.waitFor()
      await page.keyboard.press("Escape")
      await send.and(focus).waitFor()

      if (view === "board" && !touch) {
        const handle = card.getByRole("button", { name: "拖动" + task.title })
        const box = (await handle.boundingBox())!
        const height = (await card.boundingBox())!.height
        await handle.hover()
        await page.mouse.down()
        await page.mouse.move(box.x + 32, box.y + 24, { steps: 4 })
        const preview = page.locator(".task-card[inert]")
        await preview.waitFor()
        assert.ok(await edit.isDisabled() && await send.isDisabled())
        assert.ok(await more.isDisabled() && await navigate.isDisabled())
        assert.equal(await card.locator("button.task-title").evaluate((el) => getComputedStyle(el).pointerEvents), "none")
        assert.equal(await preview.locator(".task-actions button:enabled").count(), 0)
        assert.ok(Math.abs((await preview.boundingBox())!.height - height) <= 8)
        await page.keyboard.press("Escape")
        await page.mouse.up()
        await preview.waitFor({ state: "detached" })
        assert.ok(await edit.isEnabled() && await send.isEnabled())
        await navigate.click()
        await page.getByTestId("rf__node-" + task.id).waitFor()
      }
    }
    assert.deepEqual(writes, [])
    await page.close()
  }
})
