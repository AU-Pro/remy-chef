import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { it } from "node:test"
import { chromium } from "playwright"
import { CARD_WIDTH, CARD_ROW_HEIGHT } from "../packages/shared/src"
import { root, run, withTransaction } from "../apps/server/src/db"
import { suggestMerge } from "../apps/server/src/domain/cryo"
import { context } from "../apps/server/src/domain/model"
import { listen } from "../apps/server/src/routes/listen"
import { setup } from "./support"

it("冷藏室支持巡检、设置、定位与解冻，合并预览直到人工确认才写入", async (t) => {
  const dist = mkdtempSync(join(tmpdir(), "remy-cryo-"))
  t.after(() => rmSync(dist, { recursive: true, force: true }))
  const web = join(root, "apps/web")
  const vite = createRequire(join(web, "package.json"))("vite")
  await vite.build({ root: web, logLevel: "silent", build: { outDir: dist } })
  const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] })
  let server: ReturnType<typeof listen>
  t.after(async () => {
    await browser.close()
    if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const { db, req, make } = setup(t)
  await req("POST", "/projects", { name: "工作台" }, 201)
  const project = await req("POST", "/projects", { name: "采购" }, 201)
  const a = await make("idea", "反复采购", project.id)
  const b = await req("POST", "/nodes", {
    projectId: project.id, nodeKind: "proposal", title: "按月订购", x: 80, y: 400,
  }, 201)
  const task = await req("POST", "/nodes", {
    projectId: project.id, nodeKind: "task", title: "核对采购数量", x: a.x + CARD_WIDTH + 32, y: a.y + 80,
  }, 201)
  await make("task", "收集门店反馈")
  await make("note", "周一上午确认库存")
  const previousProgress = new Date(a.lastProgressAt)
  previousProgress.setUTCDate(previousProgress.getUTCDate() - 20)
  run(db, "UPDATE nodes SET last_progress_at=? WHERE id=?", previousProgress.toISOString(), a.id)
  const agent = context(db, { actorKind: "agent", actorId: "test", source: "mcp" })
  withTransaction(db, () => suggestMerge(agent, { nodeIds: [a.id, b.id], summary: "采购周期一致" }))

  server = listen(db, 0, dist)
  await once(server, "listening")
  const addr = server.address()
  assert.ok(addr && typeof addr !== "string")
  const page = await browser.newPage({
    baseURL: "http://127.0.0.1:" + addr.port, reducedMotion: "reduce",
    viewport: { width: 1366, height: 840 },
  })
  page.setDefaultTimeout(7000)
  const jsErrors: string[] = []
  page.on("pageerror", (error) => jsErrors.push(error.message))
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const panel = page.getByRole("region", { name: "冷藏室" })
  const pick = async (label: string, name: string) => {
    await panel.getByRole("combobox", { name: label }).click()
    await page.getByRole("option", { name, exact: true }).click()
  }
  const row = panel.getByRole("listitem").filter({ hasText: "反复采购" })
  const change = async (name: string) => {
    await row.getByRole("button", { name: /更多操作/ }).click()
    await page.getByRole("menuitem", { name, exact: true }).click()
  }
  const edges = () => db.prepare("SELECT count(*) AS n FROM node_edges").get()!.n
  await page.goto("/board")
  await button("冷藏室").click()
  await panel.getByText("采购周期一致").waitFor()
  const bounds = (await panel.boundingBox())!
  assert.ok(bounds.width >= 410 && bounds.width <= 450)
  const board = (await page.locator("[data-board-scroll]").boundingBox())!
  assert.ok(board.x + board.width <= bounds.x)
  assert.deepEqual(await panel.getByRole("list").evaluateAll((els) => els.map((el) => el.ariaLabel)),
    ["冷冻", "干爽"])
  assert.equal(await panel.locator(".corner-scene").count(), 0)
  await pick("按类型筛选", "Task")
  await panel.getByText("找到 2 条").waitFor()
  await pick("按项目筛选", "采购")
  await panel.getByText("找到 1 条").waitFor()
  assert.equal(await panel.getByRole("listitem").count(), 1)
  assert.equal(await panel.locator("[data-launch-task]").getAttribute("data-launch-task"), task.id)
  await panel.getByRole("searchbox").fill("门店")
  await panel.getByText("没有匹配的记录").waitFor()
  await button("重置筛选").click()
  await panel.getByText("共 5 条").waitFor()
  await button("立即巡检").click()
  await panel.getByText(/已进入冷冻期/).waitFor()
  if (process.env.REMY_BOARD_SHOTS) {
    await page.getByText(/巡检完成，新增/).waitFor({ state: "hidden" })
    await page.screenshot({ path: join(process.env.REMY_BOARD_SHOTS, "cryo.png"), animations: "disabled" })
  }
  await button("1 条建议").click()
  await panel.getByText("采购周期一致").waitFor()
  await panel.getByRole("button", { name: "冷冻 1", exact: true }).click()
  await panel.getByText("找到 1 条").waitFor()
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await change("解冻")
  await panel.getByText("没有匹配的记录").waitFor()
  await button("查看全部").click()
  await change("冻结")
  await row.getByText(/手动冻结/).waitFor()
  await change("解冻")
  await panel.getByText("采购周期一致").waitFor()
  await row.getByRole("button", { name: "定位" }).click()
  await page.locator(`.react-flow__node[data-id="${a.id}"]`).waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem("remy.space")), project.id)
  await button("冷藏室").click()
  await button("返回工作台导航").click()
  await button("冷藏室").and(page.locator(":focus")).waitFor()
  await button("冷藏室").click()
  await button("冷藏室设置").click()
  const prefs = page.getByRole("dialog", { name: "工作台设置" })
  await prefs.getByLabel("冷藏（天）").fill("15")
  assert.ok(await button("保存分档天数").isDisabled())
  await prefs.getByLabel("冷藏（天）").fill("4")
  await button("保存分档天数").click()
  await page.getByText("已保存分档天数").waitFor()
  assert.equal((await req("GET", "/cryo")).thresholds.chilled, 4)
  await page.keyboard.press("Escape")
  await prefs.waitFor({ state: "hidden" })
  await button("在画布高亮并预览连线").click()
  const preview = page.getByRole("img", { name: "合并连线预览" })
  await preview.waitFor()
  const box = await preview.boundingBox()
  const dock = await page.getByRole("navigation", { name: "工作台导航" }).boundingBox()
  assert.ok(box && dock && box.x + box.width <= dock.x)
  const position = await preview.evaluate((el) => ({ x: el.offsetLeft, y: el.offsetTop }))
  assert.deepEqual(position, { x: task.x, y: task.y + CARD_ROW_HEIGHT })
  assert.equal(await preview.locator("path").count(), 2)
  assert.equal(await page.locator(".react-flow__node.selected").count(), 2)
  assert.equal(edges(), 0)
  await button("合并为需求").click()
  await button("取消").click()
  assert.equal(edges(), 0)
  await button("合并为需求").click()
  await page.getByRole("dialog", { name: "合并为需求" }).getByLabel("标题").fill("采购计划")
  await button("确认合并").click()
  await preview.waitFor({ state: "hidden" })
  assert.equal(edges(), 2)
  const created = db.prepare("SELECT x,y FROM nodes WHERE title='采购计划'").get()
  assert.deepEqual({ ...created }, position)
  assert.equal((await req("GET", "/cryo")).suggestions.length, 0)
  await page.setViewportSize({ width: 390, height: 700 })
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" })
  await page.route("**/api/cryo", (route) => route.fulfill({
    status: 503, json: { error: { code: "busy", message: "暂时无法读取巡检结果" } },
  }), { times: 1 })
  await page.goto("/board")
  await button("打开工作台导航").click()
  await button("冷藏室").click()
  await panel.getByRole("button", { name: "重试" }).click()
  await panel.getByText("采购计划").waitFor()
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth))
  if (process.env.REMY_BOARD_SHOTS) await page.screenshot({ path: join(process.env.REMY_BOARD_SHOTS, "cryo-mobile.png"), animations: "disabled" })
  await button("关闭冷藏室").click()
  await button("打开工作台导航").and(page.locator(":focus")).waitFor()
  await button("打开工作台导航").click()
  await button("冷藏室").click()
  await panel.getByRole("listitem").filter({ hasText: "采购计划" }).getByRole("button", { name: "定位" }).click()
  await panel.waitFor({ state: "hidden" })
  await page.getByRole("region", { name: "菜品设计台画布" }).waitFor()
  assert.deepEqual(jsErrors, [])
})
