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
import { PROJECT_ORDER_KEY } from "../apps/web/src/features/board/board-matrix"
import { setup } from "./support"

it("拖动项目标题与进度条跨行插入，键盘能跨越长行，按钮和取消不写顺序", async (t) => {
  const dist = mkdtempSync(join(tmpdir(), "remy-project-sort-"))
  t.after(() => rmSync(dist, { recursive: true, force: true }))
  const web = join(root, "apps/web")
  const vite = createRequire(join(web, "package.json"))("vite")
  await vite.build({ root: web, logLevel: "silent", build: { outDir: dist } })

  const { db, req, make } = setup(t)
  for (const name of ["选题", "审稿", "发布", "存档"]) {
    const project = await req("POST", "/projects", { name }, 201)
    const count = name === "审稿" ? 16 : 1
    for (let index = 0; index < count; index++) await make("task", name + (index + 1), project.id)
  }
  await make("task", "待分类")
  await req("POST", "/projects", { name: "待启动" }, 201)

  const browser = await chromium.launch()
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
  page.setDefaultTimeout(5000)
  await page.goto("/board")
  const board = page.locator("[data-board-scroll]")
  const header = (name: string) => board.locator("section[data-project-key] > header").filter({ hasText: name })
  const order = () => board.locator("section[data-project-key] > header .project-label").allTextContents()
  const saved = () => page.evaluate((key) => localStorage.getItem(key), PROJECT_ORDER_KEY)
  const start = async (from: Locator, to: Locator) => {
    const src = (await from.boundingBox())!
    const dest = (await to.boundingBox())!
    await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2)
    await page.mouse.down()
    await page.mouse.move(dest.x + dest.width / 2, dest.y + dest.height / 2, { steps: 10 })
  }

  await header("选题").waitFor()
  assert.equal((await header("选题").boundingBox())!.height, 36)
  assert.equal(await header("无项目").getAttribute("data-project-drag-handle"), null)
  await page.getByRole("button", { name: "折叠审稿" }).click()

  const tooltip = (label: string) => page.locator("[data-slot=tooltip-content][data-open]").filter({ hasText: label })
  const actions = header("发布").getByRole("group", { name: "项目操作" })
  const buttons = actions.getByRole("button")
  assert.equal(await buttons.count(), 3)
  await header("发布").getByRole("button", { name: "折叠发布" }).focus()
  for (const [name, label] of [["在发布新建 Task", "新建 Task"], ["派发下一个", "派发下一个"], ["发布 · 项目设置", "项目设置"]]) {
    const button = actions.getByRole("button", { name, exact: true })
    await page.keyboard.press("Tab")
    await button.and(page.locator(":focus")).waitFor()
    await tooltip(label).waitFor()
    assert.equal(await button.innerText(), "")
    assert.equal(await button.locator("svg.lucide").count(), 1)
    const box = (await button.boundingBox())!
    assert.deepEqual([box.width, box.height], [24, 24])
    assert.equal(await button.evaluate((el) => getComputedStyle(el).borderWidth), "1px")
  }
  for (const button of await buttons.all()) {
    await start(button, header("选题"))
    assert.equal(await page.locator("[data-project-preview]").count(), 0)
    await page.mouse.up()
  }
  await page.getByRole("button", { name: "显示空项目" }).click()
  assert.equal(await header("无项目").getByRole("button", { name: /项目设置/ }).count(), 0)
  for (const [name, reason] of [["无项目", "无项目不能派发下一个"], ["待启动", "没有可派发的 Task"]]) {
    const dispatch = header(name).getByRole("button", { name: "派发下一个" })
    assert.ok(await dispatch.isDisabled())
    await dispatch.hover()
    await tooltip(reason).waitFor()
    await dispatch.press("Enter")
    assert.equal(await page.getByRole("dialog").count(), 0)
    assert.equal(await page.locator("[data-project-preview]").count(), 0)
  }
  await page.getByRole("button", { name: "隐藏空项目" }).click()
  assert.equal(await saved(), null)

  await start(header("发布").locator(".project-label"), header("选题"))
  await board.locator('[data-project-drop="before"]').waitFor()
  await page.locator("[data-project-preview]").waitFor()
  assert.ok(await page.locator(".dock-context[inert]").count())
  await page.keyboard.press("Escape")
  await page.mouse.up()
  assert.equal(await saved(), null)
  assert.deepEqual(await order(), ["选题", "审稿", "发布", "存档", "无项目"])

  await start(header("选题").locator("[data-project-progress]"), header("发布"))
  await board.locator('[data-project-drop="after"]').waitFor()
  await page.mouse.up()
  await board.locator("[data-project-preview]").waitFor({ state: "detached" })
  assert.deepEqual(await order(), ["审稿", "发布", "选题", "存档", "无项目"])
  await page.getByRole("button", { name: "展开审稿" }).click()
  const source = header("审稿")
  await source.press("Space")
  await page.locator("[data-project-preview]").waitFor()
  await page.keyboard.press("ArrowDown")
  await board.locator('[data-project-drop="after"]').filter({ hasText: "发布" }).waitFor()
  assert.ok(await board.evaluate((el) => el.scrollTop > 0))
  await page.keyboard.press("Enter")
  assert.deepEqual(await order(), ["发布", "审稿", "选题", "存档", "无项目"])
  await source.and(page.locator(":focus")).waitFor()
  const afterDrop = await saved()
  await page.keyboard.press("Space")
  await page.locator("[data-project-preview]").waitFor()
  await page.keyboard.press("ArrowDown")
  await board.locator('[data-project-drop="after"]').filter({ hasText: "选题" }).waitFor()
  await page.keyboard.press("ArrowUp")
  await board.locator("[data-project-drop]").waitFor({ state: "detached" })
  await page.keyboard.press("Escape")
  assert.equal(await saved(), afterDrop)

  // Simulate a multi-line header beside single-line headers, independent of system fonts.
  for (const name of ["发布", "审稿", "选题", "存档"]) {
    await page.getByRole("button", { name: "折叠" + name, exact: true }).click()
  }
  const tall = header("发布")
  await tall.evaluate((el) => { el.style.minHeight = "124px" })
  for (const [key, insertion] of [["ArrowDown", "after"], ["ArrowUp", "before"]]) {
    await tall.press("Space")
    await page.locator("[data-project-preview]").waitFor()
    await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
    await page.keyboard.press(key)
    await header("审稿").and(page.locator(`[data-project-drop="${insertion}"]`)).waitFor()
    await page.keyboard.press("Enter")
    await page.locator("[data-project-preview]").waitFor({ state: "detached" })
    assert.equal((await order()).indexOf("发布"), key === "ArrowDown" ? 1 : 0)
  }
  assert.deepEqual(errors, [])
})
