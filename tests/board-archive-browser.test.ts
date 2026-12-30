import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it, type TestContext } from "node:test"
import { chromium, type Browser, type Locator, type Page } from "playwright"
import { root } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import { setup } from "./support"

describe("后厨归档列", () => {
  let dist: string
  let browser: Browser
  before(async () => {
    dist = mkdtempSync(join(tmpdir(), "remy-board-archive-"))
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
    const api = setup(t)
    const server = listen(api.db, 0, dist)
    await once(server, "listening")
    const address = server.address()
    assert.ok(address && typeof address !== "string")
    const page = await browser.newPage({
      baseURL: "http://127.0.0.1:" + address.port,
      viewport: { width: 2300, height: 800 },
      reducedMotion: "reduce",
    })
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(error.message))
    page.setDefaultTimeout(8000)
    t.after(async () => {
      await page.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      assert.deepEqual(errors, [])
    })
    return { ...api, page }
  }

  async function checkFit(lane: Locator, expected: string[]) {
    const button = lane.getByRole("button", { name: "展开更多" })
    await button.waitFor()
    const layout = await lane.evaluate((el) => {
      const area = el.querySelector("[data-archive-viewport]")!.getBoundingClientRect()
      const more = el.querySelector("button")!.getBoundingClientRect()
      const rows = [...el.querySelectorAll<HTMLElement>("[data-archived-id]")]
      const visible = rows.filter((row) => getComputedStyle(row).visibility === "visible")
      const active = [...el.parentElement!.querySelectorAll("[data-column-id]")]
      return {
        ids: visible.map((row) => row.dataset.archivedId),
        whole: visible.every((row) => {
          const box = row.getBoundingClientRect()
          return box.top >= area.top && box.bottom <= more.top
        }),
        fits: more.top >= area.top && more.bottom <= area.bottom,
        laneHeight: el.getBoundingClientRect().height,
        activeHeight: Math.max(...active.map((col) => col.getBoundingClientRect().height)),
      }
    })
    assert.ok(layout.ids.length > 0 && layout.ids.length < expected.length, JSON.stringify(layout))
    assert.deepEqual(layout.ids, expected.slice(0, layout.ids.length))
    assert.ok(layout.whole && layout.fits, JSON.stringify(layout))
    assert.equal(layout.laneHeight, layout.activeHeight)
  }

  it("同项目只显示完整卡，三档密度和缩放不撑高双看板，浮窗按归档顺序显示全部记录", async (t) => {
    const { page, req, make } = await workbench(t)
    const project = await req("POST", "/projects", { name: "装盘", color: "blue" }, 201)
    const other = await req("POST", "/projects", { name: "仅有归档" }, 201)
    await req("PUT", "/projects/" + project.id + "/board-mode", { mode: "custom" })
    for (let i = 0; i < 10; i++) await make("task", "备料 " + i, project.id)
    const lane = page.locator(`[data-archive-lane="${project.id}"]`)
    const urls = ["/board", "/board?project=" + project.id]
    const heights = new Map<string, number>()
    for (const url of urls) {
      await page.goto(url)
      await page.getByRole("button", { name: "备料 9", exact: true }).waitFor()
      heights.set(url, (await lane.boundingBox())!.height)
    }

    const expected: string[] = []
    const longTitle = "检查中英文混排" + "VeryLongTitle".repeat(15)
    for (let i = 0; i < 36; i++) {
      const card = await make("task", i === 35 ? longTitle : "存档 " + i, project.id)
      if (i === 35) {
        await req("PATCH", "/nodes/" + card.id, {
          icon: "star", cardColor: "pink", cardWash: "deeper", borderWidth: 3, borderColor: "#123456",
        })
        await req("POST", "/canvas/delete", { space: project.id, nodeIds: [card.id], edgeIds: [] })
      } else {
        await req("DELETE", "/nodes/" + card.id, {})
      }
      expected.unshift(card.id)
      if (i === 0) {
        await page.reload()
        await lane.locator(`[data-archived-id="${card.id}"]`).waitFor()
        assert.equal(await lane.getByRole("button", { name: "展开更多" }).count(), 0)
      }
    }
    for (const key of [other.id, null]) {
      const card = await make("task", "隔离的记录", key)
      await req("DELETE", "/nodes/" + card.id, {})
    }

    for (const url of urls) {
      await page.goto(url)
      await page.getByRole("button", { name: "备料 9", exact: true }).waitFor()
      assert.equal((await lane.boundingBox())!.height, heights.get(url))
      assert.equal(await lane.locator("[data-slot=kanban-item], [data-slot=kanban-column-handle]").count(), 0)
      assert.equal(await page.locator("[data-slot=kanban-item]").count(), 10)
      assert.equal(await page.locator("[data-board-scroll] .task-card").count(), 10)
      await checkFit(lane, expected)
      const newest = lane.locator("[data-archived-id]").first()
      assert.equal(await newest.getAttribute("data-card-wash"), "deeper")
      assert.equal(await newest.locator("svg").count(), 1)
      assert.deepEqual(await newest.evaluate((el) => {
        const edge = getComputedStyle(el, "::before")
        return [edge.borderTopWidth, edge.borderTopColor]
      }), ["3px", "rgb(18, 52, 86)"])

      await page.getByRole("button", { name: "尺寸", exact: true }).click()
      await page.getByRole("button", { name: "放大看板" }).click()
      for (const label of ["紧凑", "宽览", "标准"]) {
        await page.getByRole("button", { name: label, exact: true }).click()
        await checkFit(lane, expected)
      }
      await page.getByRole("button", { name: /还原至/ }).click()
      await page.setViewportSize({ width: 1200, height: 600 })
      await checkFit(lane, expected)
      await lane.getByRole("button", { name: "展开更多" }).click()
      const dialog = page.getByRole("dialog", { name: "装盘 · 已归档" })
      await dialog.waitFor()
      const cards = dialog.locator("[data-archived-id]")
      assert.deepEqual(await cards.evaluateAll((nodes) => nodes.map((el) => el.getAttribute("data-archived-id"))), expected)
      assert.equal(await dialog.locator(".task-card").count(), 0)
      assert.equal(await dialog.locator("[data-archived-id] button").count(), 0)
      await dialog.getByText(longTitle, { exact: true }).waitFor()
      const scroll = dialog.locator("[data-slot=frame]")
      assert.ok(await scroll.evaluate((el) => el.scrollHeight > el.clientHeight))
      await cards.last().scrollIntoViewIfNeeded()
      assert.ok(await scroll.evaluate((el) => el.scrollTop > 0))
      await page.keyboard.press("Escape")
      await dialog.waitFor({ state: "detached" })
      await page.setViewportSize({ width: 2300, height: 800 })

      if (url === "/board") {
        const row = page.locator(`section[data-project-key="${other.id}"]`)
        await row.getByText("0/0", { exact: true }).waitFor()
        assert.equal(await row.locator("[data-archived-id]:visible").count(), 0)
        await row.getByRole("button", { name: "折叠仅有归档" }).click()
        assert.equal(await row.locator("[data-archive-lane]").count(), 0)
        await row.getByRole("button", { name: "展开仅有归档" }).click()
        await row.getByRole("button", { name: "展开更多" }).click()
        await page.getByRole("dialog", { name: "仅有归档 · 已归档" }).getByText("隔离的记录").waitFor()
        await page.keyboard.press("Escape")
        await page.locator('[data-archive-lane="none"]').getByRole("button", { name: "展开更多" }).waitFor()
      } else {
        assert.equal(await page.locator("[data-archive-lane]").count(), 1)
      }
    }
    await req("PUT", "/projects/" + other.id + "/board-mode", { mode: "custom" })
    await page.goto("/board?project=" + other.id)
    await page.locator(`[data-archive-lane="${other.id}"]`).getByText("隔离的记录", { exact: true }).waitFor()
    assert.equal(await page.locator("[data-slot=kanban-item]").count(), 0)
  })

  async function dragAcrossDone(page: Page, id: string, target: Locator) {
    const item = page.locator(`[data-slot=kanban-item][data-value="${id}"]`)
    await item.locator("button.task-title").hover()
    const last = item.locator("xpath=ancestor::*[@data-slot='kanban-board']").locator("[data-column-id]").last()
    const done = (await last.boundingBox())!
    await page.mouse.down()
    await page.mouse.move(done.x + done.width / 2, done.y + 32, { steps: 12 })
    await last.locator(`[data-value="${id}"]`).waitFor()
    const box = (await target.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 30, { steps: 5 })
    await page.mouse.up()
    await page.locator(".task-card[inert]").waitFor({ state: "detached" })
  }

  for (const custom of [false, true]) {
    it((custom ? "项目" : "全局") + "看板拖过完成列后归档，取消、写入失败、撤销和重做均不移列", async (t) => {
      const { page, req, make } = await workbench(t)
      const project = await req("POST", "/projects", { name: "待归档" }, 201)
      if (custom) await req("PUT", "/projects/" + project.id + "/board-mode", { mode: "custom" })
      const task = await make("task", "要归档", project.id)
      await make("task", "原列邻居", project.id)
      await make("task", "无项目任务")
      const writes: string[] = []
      page.on("request", (request) => {
        if (request.method() !== "GET") writes.push(request.method() + " " + new URL(request.url()).pathname)
      })
      await page.goto(custom ? "/board?project=" + project.id : "/board")
      const lane = page.locator(`[data-archive-lane="${project.id}"]`)
      const column = custom ? task.boardColumnId : task.globalBoardColumnId
      const source = page.locator(`[data-column-id="${column}"] [data-value="${task.id}"]`)
      const confirmation = page.getByRole("alertdialog", { name: "归档此节点？" })
      await source.waitFor()
      if (!custom) {
        await dragAcrossDone(page, task.id, page.locator('[data-archive-lane="none"]'))
        await source.waitFor()
        assert.equal(await page.getByRole("alertdialog").count(), 0)
      }
      await dragAcrossDone(page, task.id, lane)
      await confirmation.getByRole("button", { name: "取消" }).click()
      await confirmation.waitFor({ state: "detached" })
      await source.waitFor()
      assert.deepEqual(writes, [])

      const path = "/api/nodes/" + task.id
      await page.route("**" + path, (route) => route.fulfill({
        status: 409, json: { error: { code: "conflict", message: "归档写入失败" } },
      }), { times: 1 })
      await dragAcrossDone(page, task.id, lane)
      await confirmation.getByRole("button", { name: "归档" }).click()
      await page.getByText("归档写入失败", { exact: true }).waitFor()
      await confirmation.waitFor({ state: "detached" })
      await source.waitFor()
      assert.deepEqual(writes, ["DELETE " + path])

      await dragAcrossDone(page, task.id, lane)
      const [saved] = await Promise.all([
        page.waitForResponse("**" + path),
        confirmation.getByRole("button", { name: "归档" }).click(),
      ])
      assert.ok(saved.ok())
      assert.deepEqual(saved.request().postDataJSON(), {})
      assert.equal(saved.request().headers()["x-remy-scope"], custom ? project.id : "all")
      const archived = lane.locator(`[data-archived-id="${task.id}"]`)
      await archived.waitFor({ state: "attached" })
      await confirmation.waitFor({ state: "detached" })
      assert.equal(await source.count(), 0)
      assert.deepEqual(writes, ["DELETE " + path, "DELETE " + path])
      await page.keyboard.press("Control+z")
      await source.waitFor()
      assert.equal(await archived.count(), 0)
      const restored = (await req("GET", "/nodes/" + task.id)).node
      assert.equal(restored.stage, task.stage)
      assert.equal(restored.status, task.status)
      assert.equal(restored.boardColumnId, task.boardColumnId)
      assert.equal(restored.globalBoardColumnId, task.globalBoardColumnId)
      await page.keyboard.press("Control+Shift+z")
      await archived.waitFor({ state: "attached" })
      assert.deepEqual(writes.slice(2), ["POST /api/history/undo", "POST /api/history/redo"])
    })
  }

  it("归档成功后看板读取失败时，只重试读取，也能直接撤销归档", async (t) => {
    const { page, req, make } = await workbench(t)
    const task = await make("task", "网络恢复")
    await make("task", "参照")
    await page.goto("/board")
    const lane = page.locator('[data-archive-lane="none"]')
    const item = page.locator(`[data-slot=kanban-item][data-value="${task.id}"]`)
    let deletes = 0
    page.on("request", (request) => {
      if (request.method() === "DELETE") deletes++
    })
    for (const retry of [true, false]) {
      await dragAcrossDone(page, task.id, lane)
      await page.route("**/api/board?*", (route) => route.fulfill({
        status: 503, json: { error: { code: "unavailable", message: "暂时离线" } },
      }), { times: 1 })
      await page.getByRole("alertdialog").getByRole("button", { name: "归档" }).click()
      const warning = page.locator("[data-sonner-toast]").filter({ hasText: "已归档，看板刷新失败" })
      await warning.waitFor()
      await page.locator("[data-board-scroll]").getByRole("button", { name: "重试", exact: true }).waitFor()
      assert.equal(await item.count(), 0)
      assert.ok((await req("GET", "/board?track=global&filter=all")).archivedTasks.some(
        (record: { id: string }) => record.id === task.id,
      ))
      if (retry) {
        await warning.getByRole("button", { name: "重试刷新" }).click()
        await lane.locator(`[data-archived-id="${task.id}"]`).waitFor({ state: "attached" })
        await page.getByRole("alertdialog").waitFor({ state: "detached" })
        await page.keyboard.press("Control+z")
      } else {
        await warning.getByRole("button", { name: "撤销" }).click()
      }
      await item.waitFor()
      await warning.waitFor({ state: "detached" })
    }
    assert.equal(deletes, 2)
  })
})
