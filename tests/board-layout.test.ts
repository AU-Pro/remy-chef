import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { it } from "node:test"
import { chromium } from "playwright"
import { root } from "../apps/server/src/db"
import { transition } from "../apps/server/src/domain/stages"
import { listen } from "../apps/server/src/routes/listen"
import { setup } from "./support"

it("矩阵表头与项目行对齐，空单元格可拖放，窄屏能访问末列", async (t) => {
  const dist = mkdtempSync(join(tmpdir(), "remy-board-layout-"))
  t.after(() => rmSync(dist, { recursive: true, force: true }))
  const web = join(root, "apps/web")
  const vite = createRequire(join(web, "package.json"))("vite")
  await vite.build({ root: web, logLevel: "silent", build: { outDir: dist } })

  const { db, req, make, c } = setup(t, true)
  const projects = await req("GET", "/projects")
  const topics = ["整理选题清单", "补充案例来源", "核对文稿细节", "复查插图尺寸", "检查发布计划"]
  const longTitle = "检查本周选题中英文混排和超长标题是否可以正常换行" + "LongTitle".repeat(10)
  for (let i = 0; i < 80; i++) {
    const title = i === 14 ? longTitle : topics[i % topics.length] + " " + (i + 1)
    const task = await make("task", title, projects[i % 2].id)
    // Each project gets ten cards per visible column. Consecutive stages can share a column.
    const steps = [0, 1, 3, 6][Math.floor(i / 2) % 4]
    for (let step = 0; step < steps; step++) {
      transition(c, task.streamId, { action: "advance", expectedStageRevision: task.stageRevision + step })
    }
  }

  const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] })
  const server = listen(db, 0, dist)
  t.after(async () => {
    await browser.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  await once(server, "listening")
  const addr = server.address()
  assert.ok(addr && typeof addr !== "string")
  const page = await browser.newPage({
    baseURL: "http://127.0.0.1:" + addr.port,
    viewport: { width: 1440, height: 900 },
  })
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.setDefaultTimeout(8000)
  const board = page.locator("[data-board-scroll]")
  const activeCards = board.locator("[data-slot=kanban-item] .task-card")

  await page.goto("/board")
  await activeCards.first().waitFor()
  assert.equal(await board.locator(".board-corner, .header-art, .corner-scene").count(), 0)
  assert.equal(await board.locator(".stage-art, .stage-scene").count(), 0)
  assert.ok(await activeCards.count() >= 80)
  assert.ok(await board.locator("section[data-project-key]").count() >= 2)

  const headerCols = board.locator("[data-board-header] [data-column-id]")
  const archiveHeader = board.locator("[data-board-header] [data-archive-header]:last-child")
  const firstRow = board.locator("section[data-project-key]").first()
  const rowCols = firstRow.locator("[data-column-id]")
  const archive = firstRow.locator("[data-archive-lane]:last-child")
  assert.equal(await headerCols.count(), await rowCols.count())
  assert.equal(await archiveHeader.locator("[data-slot=kanban-column-handle]").count(), 0)
  assert.equal(await archive.locator("[data-slot=kanban-item]").count(), 0)
  await archive.getByText("拖入任务以归档").waitFor()
  const headerBox = (await headerCols.first().boundingBox())!
  const rowBox = (await rowCols.first().boundingBox())!
  assert.ok(Math.abs(headerBox.x - rowBox.x) < 2)
  assert.ok(Math.abs(headerBox.width - rowBox.width) < 2)

  assert.equal(headerBox.width, 312)
  assert.equal(await page.getByRole("group", { name: "看板缩放" }).count(), 0)
  await page.getByRole("button", { name: "尺寸", exact: true }).click()
  assert.equal(await page.getByRole("group", { name: "快捷筛选" }).count(), 0)
  await page.getByRole("button", { name: "紧凑", exact: true }).click()
  assert.equal((await rowCols.first().boundingBox())!.width, 264)
  await page.waitForFunction(() => document.querySelector("[data-board-scroll]")?.getAttribute("data-board-density") === "compact")
  const visible = await activeCards.evaluateAll((cards) => {
    const area = document.querySelector("[data-board-scroll]")!.getBoundingClientRect()
    const header = document.querySelector("[data-board-header]")!.getBoundingClientRect()
    return cards.filter((card) => {
      const box = card.getBoundingClientRect()
      const title = card.querySelector("button.task-title")!
      return box.left >= area.left - 1 && box.right <= area.right + 1 &&
        box.top >= header.bottom - 1 && box.bottom <= area.bottom + 1 && title.clientWidth > 0
    }).length
  })
  assert.ok(visible >= 40, "compact visible cards: " + visible)

  const firstTask = firstRow.locator(".task-card").first()
  await firstTask.getByRole("button", { name: /^任务操作 ·/ }).click()
  const compactActions = page.getByRole("group", { name: /^任务操作 ·/ })
  const compactLog = compactActions.getByRole("button", { name: /^执行日志 ·/ })
  await compactLog.click()
  const journal = page.getByRole("dialog", { name: "执行日志" })
  await journal.getByRole("group", { name: "全部执行阶段" }).waitFor()
  await page.keyboard.press("Escape")
  await journal.waitFor({ state: "detached" })
  await compactLog.and(page.locator(":focus")).waitFor()
  await compactActions.getByRole("button", { name: /^卡片属性 ·/ }).click()
  await page.getByRole("group", { name: "拖动调整重要度和紧急度" }).waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("dialog", { name: "卡片属性" }).waitFor({ state: "detached" })
  await compactActions.getByRole("button", { name: "编辑" }).click()
  await page.locator('[data-slot="popover-content"]').waitFor({ state: "detached" })
  await page.getByRole("complementary", { name: "Task 详情" }).getByLabel("关闭详情").click()
  await page.getByRole("complementary", { name: "Task 详情" }).waitFor({ state: "hidden" })
  await page.getByRole("button", { name: "标准", exact: true }).click()
  const longButton = board.getByRole("button", { name: longTitle, exact: true })
  assert.ok(await longButton.evaluate((el) => {
    const label = el.querySelector("span")!
    return label.scrollHeight > label.clientHeight && getComputedStyle(label).webkitLineClamp === "2" &&
      el.title.startsWith(el.textContent!)
  }))
  for (const [width, height, colorScheme] of [
    [1440, 900, "light"], [1280, 720, "dark"], [390, 844, "light"],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ colorScheme })
    await page.waitForFunction((dark) => document.documentElement.classList.contains("dark") === dark, colorScheme === "dark")
    await board.evaluate((el) => { el.scrollLeft = 0; el.scrollTop = 0 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1))
    await board.evaluate((el) => { el.scrollLeft = el.scrollWidth })
    const last = (await archiveHeader.boundingBox())!
    const cell = (await archive.boundingBox())!
    assert.ok(Math.abs(last.x - cell.x) < 1 && Math.abs(last.width - cell.width) < 1)
    const area = (await board.boundingBox())!
    assert.ok(last.x + last.width <= area.x + area.width + 2)
  }

  await t.test("滚轮和捏合方向一致，切档保持首个完整可见任务的双向偏移", async () => {
    await page.setViewportSize({ width: 820, height: 680 })
    await board.evaluate((el) => { el.scrollLeft = 156; el.scrollTop = 218 })
    const firstVisible = () => board.evaluate((el) => {
      const area = el.getBoundingClientRect()
      const header = el.querySelector("[data-board-header]")!.getBoundingClientRect()
      for (const card of el.querySelectorAll<HTMLElement>("[data-slot=kanban-item]")) {
        const rect = card.getBoundingClientRect()
        if (rect.left >= area.left && rect.right <= area.left + el.clientWidth &&
            rect.top >= header.bottom && rect.bottom <= area.top + el.clientHeight) {
          return { id: card.dataset.value, x: rect.left - area.left, y: rect.top - area.top }
        }
      }
    })
    const anchor = await firstVisible()
    assert.ok(anchor?.id)
    const check = async (density: string, target = anchor) => {
      assert.ok(target?.id)
      await page.locator(`[data-board-scroll][data-board-density="${density}"]`).waitFor()
      const offset = await board.locator(`[data-slot=kanban-item][data-value="${target.id}"]`).evaluate((item) => {
        const rect = item.getBoundingClientRect()
        const area = item.closest("[data-board-scroll]")!.getBoundingClientRect()
        return { x: rect.left - area.left, y: rect.top - area.top }
      })
      assert.ok(Math.abs(offset.x - target.x) <= 1 && Math.abs(offset.y - target.y) <= 1,
        JSON.stringify({ density, offset, target }))
    }
    for (const [modifier, deltaY, density] of [
      ["ctrlKey", -70, "expanded"], ["metaKey", 70, "standard"],
      ["ctrlKey", 70, "compact"], ["metaKey", -70, "standard"],
    ] as const) {
      const cancelled = await board.evaluate((el, { modifier, deltaY }) =>
        !el.dispatchEvent(new WheelEvent("wheel", { [modifier]: true, deltaY, cancelable: true, bubbles: true })),
      { modifier, deltaY })
      assert.ok(cancelled)
      await check(density)
      await page.waitForTimeout(260) // Advance beyond the 250 ms gesture cooldown.
    }
    for (const [scale, density] of [[1.15, "expanded"], [0.87, "standard"]] as const) {
      await board.evaluate((el, scale) => {
        for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
          el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }),
            { scale: type === "gesturestart" ? 1 : scale }))
        }
      }, scale)
      await check(density)
      await page.waitForTimeout(260)
    }
    await page.keyboard.press("Alt+Digit3")
    await check("expanded")
    assert.equal((await headerCols.first().boundingBox())!.width, 352)
    await page.getByRole("button", { name: "标准", exact: true }).click()
    await check("standard")
    await board.evaluate((el) => { el.scrollTop += 160 })
    const next = await firstVisible()
    assert.ok(next?.id && next.id !== anchor.id)
    await page.getByRole("button", { name: "紧凑", exact: true }).click()
    await check("compact", next)
    await page.getByRole("button", { name: "标准", exact: true }).click()
    await check("standard", next)
  })

  await page.setViewportSize({ width: 1280, height: 720 })
  const zoom = page.getByRole("group", { name: "看板缩放" })
  const minus = zoom.getByRole("button", { name: "缩小看板" })
  const plus = zoom.getByRole("button", { name: "放大看板" })
  const reset = zoom.getByRole("button", { name: /还原至/ })
  const controls = await minus.boundingBox()
  for (const [button, limit] of [[minus, 60], [plus, 150]] as const) {
    for (let step = 0; step < Math.abs(100 - limit) / 10; step++) await button.click()
    assert.ok(await button.isDisabled())
    assert.equal(await reset.innerText(), limit + "%")
    assert.equal((await minus.boundingBox())!.width, controls!.width)
    assert.ok(Math.abs((await headerCols.first().boundingBox())!.width - 312 * limit / 100) < 1)
    assert.ok(Math.abs((await rowCols.first().boundingBox())!.width - 312 * limit / 100) < 1)
    await board.evaluate((el) => { el.scrollLeft = el.scrollWidth })
    const area = (await board.boundingBox())!
    const end = (await archiveHeader.boundingBox())!
    assert.ok(Math.abs(end.x - (await archive.boundingBox())!.x) < 1)
    assert.ok(end.x + end.width <= area.x + area.width + 1)
    await reset.click()
    assert.equal((await headerCols.first().boundingBox())!.width, 312)
  }
  await board.evaluate((el) => { el.scrollLeft = 0; el.scrollTop = 0 })
  const handle = board.locator("[data-board-header] [data-slot=kanban-column-handle]").first()
  const handleBox = (await handle.boundingBox())!
  await page.mouse.move(handleBox.x + 8, handleBox.y + 8)
  await page.mouse.down()
  await page.mouse.move(handleBox.x + 40, handleBox.y + 12, { steps: 4 })
  await page.locator("[data-column-preview]").waitFor()
  await page.keyboard.press("Escape")
  await page.mouse.up()
  await page.locator("[data-column-preview]").waitFor({ state: "detached" })

  const writes: string[] = []
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/board/moves")
      writes.push(request.postData() ?? "")
  })
  const rows = board.locator("section[data-project-key]")
  assert.ok(await rows.count() >= 2)
  const source = rows.nth(0).locator("[data-column-id]").first().locator("[data-slot=kanban-item]").last()
  const other = rows.nth(1).locator("[data-column-id]").first()
  await other.evaluate((el) => el.scrollIntoView({ block: "center" }))
  const grip = source.locator("button.task-title")
  await grip.evaluate((el) => el.scrollIntoView({ block: "center" }))
  const from = (await grip.boundingBox())!
  const to = (await other.boundingBox())!
  await page.mouse.move(from.x + 8, from.y + 8)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, to.y + 20, { steps: 10 })
  await page.locator(".task-card[inert]").waitFor()
  await page.mouse.up()
  await page.locator(".task-card[inert]").waitFor({ state: "detached" })
  assert.deepEqual(writes, [])

  const empty = firstRow.locator("[data-column-id]").filter({ hasNot: page.locator(".task-card") }).first()
  if (await empty.count()) {
    assert.equal(await empty.locator("[data-slot=empty], button").count(), 0)
  }

  await req("PATCH", "/settings", { navDock: "left", navCollapsed: false })
  for (const cryoFirst of [false, true]) {
    await t.test(`先开${cryoFirst ? "冷藏室" : "详情"}再缩放，操作可点且保留正文焦点与筛选`, async () => {
      await page.setViewportSize({ width: 820, height: 780 })
      await page.goto("/board")
      const cryo = page.getByRole("button", { name: "冷藏室", exact: true })
      const search = page.getByRole("searchbox", { name: "搜索冷藏室" })
      const toolbar = page.getByRole("toolbar", { name: "详情操作" })
      if (cryoFirst) await cryo.click()
      await board.getByRole("button", { name: "整理三种开场样例", exact: true }).click()
      await toolbar.waitFor()
      if (!cryoFirst) await cryo.click()
      await search.fill("开场")
      const body = page.getByLabel("Markdown 正文")
      await body.fill("保留编辑内容")
      for (const width of [820, 1152, 1024, 900, 800, 768]) {
        await page.setViewportSize({ width, height: 780 })
        const orientation = width === 1152 ? "vertical" : "horizontal"
        await page.locator(`[aria-label="详情操作"][aria-orientation="${orientation}"]`).waitFor()
        const hits = await toolbar.getByRole("button").evaluateAll((buttons) => buttons.map((button) => {
          const box = button.getBoundingClientRect()
          return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        }))
        assert.deepEqual(hits, [true, true], String(width))
        assert.ok(await body.evaluate((el) => el === document.activeElement))
      }
      assert.equal(await body.inputValue(), "保留编辑内容")
      assert.equal(await search.inputValue(), "开场")
      const log = toolbar.getByRole("button", { name: "执行日志" })
      await log.click()
      await page.getByRole("button", { name: "关闭执行日志" }).click()
      await log.and(page.locator(":focus")).waitFor()
      await log.press("ArrowRight")
      assert.ok(await toolbar.getByRole("button", { name: "属性" }).evaluate((el) => el === document.activeElement))
    })
  }
  await t.test("自定义项目泳道在 100% 和 120% 缩放下滚到中段后切档，阅读卡片相对泳道顶部的偏移保持在 2px 内", async () => {
    const project = await req("POST", "/projects", { name: "独立滚动泳道" }, 201)
    await req("PUT", "/projects/" + project.id + "/board-mode", { mode: "custom" })
    for (let i = 0; i < 32; i++) await make("task", "阅读任务 " + (i + 1), project.id)
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto("/board?project=" + project.id)
    await page.getByRole("button", { name: "尺寸", exact: true }).click()
    const lane = board.locator(".lane").filter({ hasText: "阅读任务 1" })
    const anchor = lane.locator("[data-slot=kanban-item]").nth(15)
    await anchor.waitFor()
    assert.equal(await board.getAttribute("data-board-density"), "standard")
    assert.equal(await board.locator("[data-board-header]").count(), 0)
    const id = await anchor.getAttribute("data-value")
    assert.ok(id)
    for (const zoom of [1, 1.2]) {
      if (zoom === 1.2) {
        await plus.click()
        await plus.click()
      }
      await anchor.evaluate((item, zoom) => {
        const list = item.closest(".lane")!
        list.scrollTop += (item.getBoundingClientRect().top - list.getBoundingClientRect().top - 12) / zoom
      }, zoom)
      const position = () => lane.locator(`[data-value="${id}"]`).evaluate((item) => {
        const list = item.closest(".lane")!
        const rect = item.getBoundingClientRect()
        const top = rect.top - list.getBoundingClientRect().top
        return { top, visible: top >= 0 && top + rect.height <= list.getBoundingClientRect().height, scrollTop: list.scrollTop }
      })
      const initial = await position()
      assert.ok(initial.visible && initial.scrollTop > 0 && Math.abs(initial.top - 12) <= 1, JSON.stringify(initial))
      for (const [label, density] of [["紧凑", "compact"], ["宽览", "expanded"], ["标准", "standard"]]) {
        await page.getByRole("button", { name: label, exact: true }).click()
        await page.locator(`[data-board-scroll][data-board-density="${density}"]`).waitFor()
        const current = await position()
        assert.ok(current.visible && Math.abs(current.top - initial.top) <= 2, JSON.stringify({ zoom, density, initial, current }))
      }
    }
  })
  await t.test("看板尺寸的密度和缩放刷新后保留，非法缩放回退 100%", async () => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto("/board")
    await activeCards.first().waitFor()
    await page.getByRole("button", { name: "尺寸", exact: true }).click()
    await page.getByRole("group", { name: "看板缩放" }).getByRole("button", { name: /还原至/ }).click()
    await page.getByRole("button", { name: "宽览", exact: true }).click()
    const zoom = page.getByRole("group", { name: "看板缩放" })
    const plus = zoom.getByRole("button", { name: "放大看板" })
    await plus.click()
    await plus.click()
    assert.equal(await zoom.getByRole("button", { name: /还原至/ }).innerText(), "120%")
    assert.equal(await page.evaluate(() => localStorage.getItem("remy.board.density.v1")), "expanded")
    assert.equal(await page.evaluate(() => localStorage.getItem("remy.board.zoom.v1")), "120")
    await page.reload()
    await activeCards.first().waitFor()
    await page.getByRole("button", { name: "尺寸", exact: true }).click()
    assert.equal(await board.getAttribute("data-board-density"), "expanded")
    assert.equal(await page.getByRole("group", { name: "看板缩放" }).getByRole("button", { name: /还原至/ }).innerText(), "120%")
    const headerCols = board.locator("[data-board-header] [data-column-id]")
    const rowCols = board.locator("section[data-project-key]").first().locator("[data-column-id]")
    assert.ok(Math.abs((await headerCols.first().boundingBox())!.width - 352 * 1.2) < 1)
    assert.ok(Math.abs((await rowCols.first().boundingBox())!.width - 352 * 1.2) < 1)
    for (const bad of ["999", "abc"]) {
      await page.evaluate((value) => localStorage.setItem("remy.board.zoom.v1", value), bad)
      await page.reload()
      await activeCards.first().waitFor()
      await page.getByRole("button", { name: "尺寸", exact: true }).click()
      assert.equal(await board.getAttribute("data-board-density"), "expanded")
      assert.equal(await page.getByRole("group", { name: "看板缩放" }).getByRole("button", { name: /还原至/ }).innerText(), "100%")
      assert.ok(Math.abs((await board.locator("[data-board-header] [data-column-id]").first().boundingBox())!.width - 352) < 1)
    }
  })
  assert.deepEqual(errors, [])
})
