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

it("密集看板各列等高并独立滚动，窄屏能访问最后一张卡和最后一列", async (t) => {
  const dist = mkdtempSync(join(tmpdir(), "remy-board-layout-"))
  t.after(() => rmSync(dist, { recursive: true, force: true }))
  const web = join(root, "apps/web")
  const vite = createRequire(join(web, "package.json"))("vite")
  await vite.build({ root: web, logLevel: "silent", build: { outDir: dist } })

  const { db, req, make, c } = setup(t, true)
  const projects = await req("GET", "/projects")
  // Together with the four sample tasks, 37 cards, 16 in the first lane.
  const topics = ["整理选题清单", "补充案例来源", "核对文稿细节", "复查插图尺寸", "检查发布计划"]
  for (let i = 0; i < 33; i++) {
    const title = i === 14 ? "检查本周选题中英文混排和超长标题是否可以正常换行" : topics[i % topics.length] + " " + (i + 1)
    const task = await make("task", title, projects[i % 2].id)
    const steps = i < 15 ? 0 : i < 24 ? 1 + i % 2 : 3 + i % 3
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
  const lanes = board.locator(".board-lane")
  const first = lanes.first()
  const list = first.locator(".lane")
  const scene = page.locator(".pipeline-header .kitchen")
  const capture = async (name: string) => {
    if (process.env.REMY_BOARD_SHOTS) {
      await page.screenshot({ path: join(process.env.REMY_BOARD_SHOTS, name + ".png"), animations: "disabled" })
    }
  }

  await page.goto("/board")
  const pot = scene.locator('image[data-layer="stew"]')
  await pot.waitFor()
  assert.equal(await board.locator(".board-corner, .header-art, .corner-scene").count(), 0)
  await page.waitForFunction(() => document.querySelector(".stage-art")?.getAttribute("data-scene-playing") === "true")
  assert.equal(await board.locator(".task-card").count(), 37)
  assert.equal(await first.locator(".task-card").count(), 16)
  const firstCard = list.locator(".task-card").first()
  await firstCard.hover()
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".stage-accents")!).opacity === "1")
  await page.mouse.move(0, 0)
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".stage-accents")!).opacity === "0")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await firstCard.locator('[data-scene-static="true"]').waitFor()
  for (const [width, height, colorScheme] of [
    [1440, 900, "light"], [1280, 720, "dark"], [390, 844, "light"],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ colorScheme })
    await page.waitForFunction((dark) => document.documentElement.classList.contains("dark") === dark, colorScheme === "dark")
    await list.evaluate((el) => { el.scrollTop = 0 })
    await board.evaluate((el) => { el.scrollLeft = 0 })
    await capture("board-" + width)

    const area = (await board.boundingBox())!
    const left = (await first.boundingBox())!
    assert.equal(left.width, 324)
    const cardBox = (await firstCard.boundingBox())!
    assert.equal(cardBox.width, await list.evaluate((el) => el.clientWidth))
    const headerArt = (await scene.boundingBox())!
    const stew = (await pot.boundingBox())!
    assert.ok(stew.width > headerArt.width / 2 && stew.width < headerArt.width)
    assert.ok(Math.abs(stew.width / stew.height - 520 / 350) < .01)
    assert.ok(stew.y >= headerArt.y && stew.y + stew.height <= headerArt.y + headerArt.height)
    assert.ok(headerArt.y + headerArt.height < (await page.getByLabel("新建 Task", { exact: true }).boundingBox())!.y)
    const heights = await lanes.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))
    assert.ok(heights.every((h) => h === left.height))
    assert.equal(left.height, await board.evaluate((el) => el.clientHeight - 8))
    assert.ok(await board.evaluate((el) => el.scrollWidth > el.clientWidth && el.scrollHeight <= el.clientHeight))
    assert.ok(await list.evaluate((el) => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth))
    const art = (await firstCard.locator(".stage-art").boundingBox())!
    const progress = (await firstCard.getByRole("progressbar").boundingBox())!
    assert.equal(art.width, 52)
    assert.ok(progress.x > art.x + art.width)
    assert.ok(progress.y > art.y && progress.y + progress.height < art.y + art.height)
    assert.equal(await firstCard.locator(".stage-prop").evaluate((el) => getComputedStyle(el).animationName), "none")
    assert.equal(await firstCard.locator("[data-launch-task]").evaluate((el) => getComputedStyle(el).opacity), "1")
    await list.evaluate((el) => { el.scrollTop = el.scrollHeight })
    const last = (await list.locator(".task-card").last().boundingBox())!
    assert.ok(last.y >= left.y && last.y + last.height <= left.y + left.height)
    assert.equal(await lanes.nth(1).locator(".lane").evaluate((el) => el.scrollTop), 0)
    await board.evaluate((el) => { el.scrollLeft = el.scrollWidth })
    const end = (await lanes.last().boundingBox())!
    assert.ok(end.x >= area.x && end.x + end.width <= area.x + area.width + 1)
  }
  await page.setViewportSize({ width: 1280, height: 720 })
  await board.evaluate((el) => { el.scrollLeft = 0 })
  await list.evaluate((el) => { el.scrollTop = el.scrollHeight })
  const left = (await first.boundingBox())!
  const handle = (await first.locator("[data-slot=kanban-column-handle]").boundingBox())!
  await page.mouse.move(handle.x + 10, handle.y + 10)
  await page.mouse.down()
  await page.mouse.move(handle.x + 26, handle.y + 24, { steps: 4 })
  const preview = page.locator("[data-column-preview]")
  await preview.waitFor()
  const scrollTop = await list.evaluate((el) => el.scrollTop)
  assert.ok(scrollTop > 0)
  assert.equal(await preview.locator(".lane").evaluate((el) => el.scrollTop), scrollTop)
  assert.ok(Math.abs((await preview.boundingBox())!.height - left.height) < 1)
  assert.equal((await preview.boundingBox())!.width, left.width)
  await page.keyboard.press("Escape")
  await page.mouse.up()
  await preview.waitFor({ state: "detached" })

  const tail = first.locator("[data-slot=kanban-item]").last()
  const id = await tail.getAttribute("data-value")
  const grip = (await tail.locator("[data-slot=kanban-item-handle]").boundingBox())!
  const target = (await lanes.nth(1).locator(".task-card").first().boundingBox())!
  await page.mouse.move(grip.x + 10, grip.y + 10)
  await page.mouse.down()
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 10 })
  const moved = lanes.nth(1).locator(`[data-value="${id}"]`)
  await moved.waitFor()
  const response = page.waitForResponse("**/api/board/moves")
  await page.mouse.up()
  assert.ok((await response).ok())
  await page.locator(".task-card[inert]").waitFor({ state: "detached" })
  await moved.getByRole("progressbar", { name: "任务进度 规划" }).waitFor()
  for (const operation of ["undo", "redo"] as const) {
    const saved = page.waitForResponse("**/api/history/" + operation)
    await page.keyboard.press(operation === "undo" ? "Control+z" : "Control+Shift+z")
    assert.ok((await saved).ok())
    await (operation === "undo" ? first : lanes.nth(1)).locator(`[data-value="${id}"]`).waitFor()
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
      for (const width of [820, 1024, 900, 800, 768]) {
        await page.setViewportSize({ width, height: 780 })
        const orientation = width === 1024 ? "vertical" : "horizontal"
        await page.locator(`[aria-label="详情操作"][aria-orientation="${orientation}"]`).waitFor()
        const hits = await toolbar.getByRole("button").evaluateAll((buttons) => buttons.map((button) => {
          const box = button.getBoundingClientRect()
          return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        }))
        assert.deepEqual(hits, [true, true, true, true, true], String(width))
        assert.ok(await body.evaluate((el) => el === document.activeElement))
      }
      assert.equal(await body.inputValue(), "保留编辑内容")
      assert.equal(await search.inputValue(), "开场")
      const stages = toolbar.getByRole("button", { name: "执行阶段" })
      await stages.click()
      await page.getByRole("button", { name: "关闭执行阶段" }).click()
      await stages.press("ArrowRight")
      assert.ok(await toolbar.getByRole("button", { name: "T3 批次" }).evaluate((el) => el === document.activeElement))
    })
  }
  assert.deepEqual(errors, [])
})
