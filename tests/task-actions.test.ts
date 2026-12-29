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
      const properties = group.getByRole("button", { name: "卡片属性 · " + task.title })
      const send = group.getByRole("button", { name: launchName })
      const log = group.getByRole("button", { name: "执行日志 · " + task.title })
      const destination = view === "canvas" ? "去后厨看板" : "回菜品设计台定位"
      const navigate = group.getByRole("button", { name: destination })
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
      if (view === "board") {
        // A preview positioned from the short title can cover the grip or actions.
        const preview = page.locator("[data-slot=hover-card-content]")
        await preview.waitFor()
        const area = (await card.boundingBox())!
        const popup = (await preview.boundingBox())!
        assert.ok(popup.x >= area.x + area.width || popup.x + popup.width <= area.x ||
          popup.y >= area.y + area.height || popup.y + popup.height <= area.y, JSON.stringify({ area, popup }))
      }
      await checkOpacity("1")
      await page.evaluate(() => document.fonts.ready)
      assert.equal(await edit.getAttribute("aria-label"), "编辑")
      assert.equal(await group.innerText(), "")
      assert.deepEqual(await group.locator("button img.rh-art").evaluateAll((images) =>
        images.map((el) => el.getAttribute("src"))), [
        "/icons/ui/locate-24.png", "/cursors/pencil.png", "/icons/ui/send-t3-24.png",
        "/icons/ui/workbench-settings-24.png", "/icons/ui/paint-brush-24.png", "/scenes/stage/plan.png",
      ])
      assert.ok(await group.locator("button img").evaluateAll(async (images: HTMLImageElement[]) => {
        await Promise.all(images.map((img) => img.decode()))
        return images.every((img) => !img.draggable && img.alt === "" && img.getAttribute("aria-hidden") === "true")
      }))
      assert.equal(await card.locator('[data-slot=button-group], [data-slot=separator]').count(), 0)
      assert.equal(await group.getByRole("button").count(), 6)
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
      assert.equal(await group.getByRole("button").count(), 6)
      for (const button of [navigate, edit, send, properties, log]) {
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
      const tooltip = (label: string) => page.locator("[data-slot=tooltip-content][data-open]").filter({ hasText: label })
      if (!touch) {
        for (const [button, label] of [[navigate, destination], [edit, "编辑"], [send, "发送到 T3"], [log, "执行日志"]] as const) {
          await button.hover()
          await tooltip(label).waitFor()
        }
        await page.mouse.move(0, 0)
      }
      await edit.focus()
      await page.keyboard.press("Shift+Tab")
      await navigate.and(focus).waitFor()
      await tooltip(destination).waitFor()
      await checkOpacity("1")
      if (touch) await properties.tap()
      else await properties.press("Enter")
      const props = page.locator('[data-slot="popover-content"][data-open]').filter({
        has: page.getByRole("button", { name: "归档", exact: true }),
      })
      await props.getByRole("button", { name: "冻结" }).waitFor()
      await props.getByRole("button", { name: "归档" }).waitFor()
      const color = props.getByRole("radio", { name: "天青" })
      assert.ok(await color.isChecked())
      if (!touch) {
        await color.focus()
        await color.and(focus).waitFor()
      }
      await page.keyboard.press("Escape")
      await color.waitFor({ state: "hidden" })
      await properties.and(focus).waitFor()
      if (touch) await log.tap()
      else await log.press("Enter")
      const journal = page.getByRole("dialog", { name: "执行日志", exact: true })
      await journal.getByText(task.title, { exact: true }).waitFor()
      const tabs = journal.getByRole("tablist")
      const panel = journal.getByRole("tabpanel")
      await panel.getByRole("button", { name: "推进至规划" }).waitFor()
      assert.equal(await journal.getByRole("tab", { selected: true }).getAttribute("aria-label"), "执行阶段")
      assert.equal((await tabs.getAttribute("aria-orientation")) ?? "horizontal", touch ? "horizontal" : "vertical")
      const menuBox = (await tabs.boundingBox())!
      const contentBox = (await panel.boundingBox())!
      assert.ok(contentBox.height <= 680)
      assert.ok(touch ? menuBox.y + menuBox.height <= contentBox.y : menuBox.x + menuBox.width <= contentBox.x)
      assert.ok(await journal.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
      await capture(journal, "log-" + view + "-" + viewport.width)
      await activate(journal.getByRole("tab", { name: "T3 批次" }))
      const add = journal.getByRole("button", { name: "新建批次" })
      await activate(add)
      const batch = page.getByRole("dialog", { name: "新建批次" })
      await batch.getByLabel("批次名称").fill("取消测试")
      await page.keyboard.press("Escape")
      await batch.waitFor({ state: "hidden" })
      await add.and(focus).waitFor()
      const launch = journal.getByRole("button", { name: "派发到 T3" })
      await activate(launch)
      await dialog.getByText("test-kitchen").waitFor()
      await page.keyboard.press("Escape")
      await dialog.waitFor({ state: "hidden" })
      await launch.and(focus).waitFor()
      await activate(journal.getByRole("tab", { name: "流转日志／追溯" }))
      await panel.getByText(/开始执行/).waitFor()
      await page.keyboard.press("Escape")
      await journal.waitFor({ state: "hidden" })
      await log.and(focus).waitFor()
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
      const toolbar = frame.getByRole("toolbar", { name: "详情操作" })
      await toolbar.waitFor()
      assert.deepEqual(await toolbar.getByRole("button").evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute("aria-label"))), ["执行日志", "属性"])
      const detailLog = toolbar.getByRole("button", { name: "执行日志" })
      await activate(detailLog)
      await journal.getByRole("tab", { name: "执行阶段", selected: true }).waitFor()
      await activate(journal.getByRole("button", { name: "关闭执行日志" }))
      await detailLog.and(focus).waitFor()
      await activate(toolbar.getByRole("button", { name: "属性" }))
      await props.getByRole("button", { name: "冻结" }).waitFor()
      await props.getByRole("button", { name: "归档" }).waitFor()
      assert.ok(await color.isChecked())
      await page.keyboard.press("Escape")
      await props.waitFor({ state: "hidden" })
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
          await page.getByRole("button", { name: "新增泳道列" }).click()
          const addColumn = page.getByRole("dialog", { name: "新增泳道列" })
          await addColumn.waitFor()
          await page.keyboard.press("Escape")
          await addColumn.waitFor({ state: "hidden" })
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
        const handle = card.getByRole("button", { name: task.title, exact: true })
        await dialog.waitFor({ state: "detached" })
        const box = (await handle.boundingBox())!
        const height = (await card.boundingBox())!.height
        await page.mouse.move(1, 1)
        await handle.focus()
        await handle.hover()
        await page.mouse.down()
        await page.mouse.move(box.x - 40, box.y + box.height / 2, { steps: 4 })
        const preview = page.locator(".task-card[inert]")
        await preview.waitFor()
        assert.ok(await edit.isDisabled() && await send.isDisabled())
        assert.ok(await log.isDisabled() && await navigate.isDisabled() && await properties.isDisabled())
        assert.equal(await card.locator("button.task-title").evaluate((el) => getComputedStyle(el).pointerEvents), "none")
        assert.equal(await preview.locator(".task-actions button").count(), 6)
        assert.equal(await preview.locator(".task-actions button:enabled").count(), 0)
        assert.ok(Math.abs((await preview.boundingBox())!.height - height) <= 8)
        await page.keyboard.press("Escape")
        await page.mouse.up()
        await preview.waitFor({ state: "detached" })
        assert.ok(await edit.isEnabled() && await send.isEnabled())
        await navigate.click()
        await page.getByTestId("rf__node-" + task.id).waitFor()
      } else if (view === "board") {
        const projectFilter = page.getByRole("combobox", { name: "项目筛选" })
        await page.getByRole("button", { name: "打开工作台导航" }).tap()
        await projectFilter.tap()
        await page.getByRole("option", { name: "全部项目" }).tap()
        await projectFilter.and(focus).waitFor()
        assert.equal(await projectFilter.innerText(), "全部项目")
        await page.getByRole("listbox").waitFor({ state: "hidden" })
        await page.keyboard.press("Escape")
        await projectFilter.waitFor({ state: "hidden" })

        const title = card.locator("button.task-title")
        await title.tap()
        await inspector.getByRole("button", { name: "关闭详情" }).tap()
        await inspector.waitFor({ state: "hidden" })
        const box = (await title.boundingBox())!
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        const session = await page.context().newCDPSession(page)
        const touchAt = (type: "touchStart" | "touchMove" | "touchEnd", dx = 0) =>
          session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: x + dx, y }] })
        const preview = page.locator(".task-card[inert]")
        await touchAt("touchStart")
        await preview.waitFor()
        await touchAt("touchMove", -40)
        await page.keyboard.press("Escape")
        await touchAt("touchEnd")
        await preview.waitFor({ state: "detached" })
        await touchAt("touchStart")
        // Verify the swipe itself, before Chromium applies momentum on release.
        for (let dx = -18; dx >= -126; dx -= 18) await touchAt("touchMove", dx)
        await page.waitForFunction(() => document.querySelector("[data-board-scroll]")!.scrollLeft > 0)
        await touchAt("touchEnd")
        assert.equal(await preview.count(), 0)
        assert.equal(await inspector.count(), 0)
      }
    }
    assert.deepEqual(writes, [])
    await page.close()
  }
})
