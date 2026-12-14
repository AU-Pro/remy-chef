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
    projectId: project.id, nodeKind: "task", x: 40, y: 200,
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

    for (const view of ["canvas", "board"]) {
      await page.goto("/" + view + "?project=" + project.id)
      const card = page.locator(view === "canvas" ? ".flow-tile" : ".task-card").filter({ hasText: task.title })
      const group = card.getByRole("group", { name: "任务操作 · " + task.title })
      const edit = group.getByRole("button", { name: "编辑", exact: true })
      const send = group.getByRole("button", { name: launchName })
      await send.waitFor()
      await page.evaluate(() => document.fonts.ready)
      assert.equal(await edit.innerText(), "编辑")
      assert.equal(await send.innerText(), "T3")
      assert.equal(await send.getAttribute("title"), "发送到 T3 推进")
      assert.equal(await group.getByRole("button").count(), 2)
      assert.ok(await group.evaluate((actions) => {
        const [left, right] = actions.querySelectorAll("button")
        const a = left.getBoundingClientRect()
        const b = right.getBoundingClientRect()
        const bounds = actions.closest(".task-card, .flow-tile")!.getBoundingClientRect()
        return a.height === b.height && a.top === b.top && a.right < b.left &&
          a.left >= bounds.left && b.right <= bounds.right && b.right <= innerWidth &&
          [left, right].every((button) => button.checkVisibility({ checkOpacity: true }))
      }))
      await capture(card, view + "-" + viewport.width)
      if (view === "board") {
        const name = card.getByTitle(project.name)
        const palette = card.getByRole("button", { name: /设置卡片背景色/ })
        const resting = (await name.boundingBox())!
        const actions = await group.boundingBox()
        assert.equal(await palette.evaluate((button) => button.checkVisibility({ checkOpacity: true })), touch)
        if (!touch) await edit.hover()
        const showing = (await name.boundingBox())!
        assert.ok(showing.width > 0 && showing.x + showing.width <= (await palette.boundingBox())!.x)
        assert.deepEqual(await group.boundingBox(), actions)
        if (!touch) {
          assert.ok(resting.width - showing.width >= 48)
          await capture(card, "board-hover")
          await page.mouse.move(0, 0)
          await edit.focus()
          await page.keyboard.press("Shift+Tab")
          await card.getByRole("button", { name: "回菜品设计台定位" }).and(focus).waitFor()
          assert.deepEqual(await name.boundingBox(), showing)
          assert.deepEqual(await group.boundingBox(), actions)
        }
      }
      await activate(send)
      await dialog.getByText("test-kitchen").waitFor()
      assert.equal(await inspector.count(), 0)
      assert.equal(await page.locator(".react-flow__node.selected").count(), 0)
      await activate(dialog.getByRole("button", { name: "取消" }))
      await send.and(focus).waitFor()

      await activate(edit)
      assert.equal(await inspector.getByRole("textbox", { name: "标题", exact: true }).inputValue(), task.title)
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
        assert.ok(Math.abs((await preview.boundingBox())!.height - height) <= 1)
        await page.keyboard.press("Escape")
        await page.mouse.up()
        await preview.waitFor({ state: "detached" })
        assert.ok(await edit.isEnabled() && await send.isEnabled())
        await card.getByRole("button", { name: "回菜品设计台定位" }).click()
        await page.getByTestId("rf__node-" + task.id).waitFor()
      }
    }
    assert.deepEqual(writes, [])
    await page.close()
  }
})
