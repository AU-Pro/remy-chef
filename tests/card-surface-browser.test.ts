import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it, type TestContext } from "node:test"
import { chromium, type Browser, type BrowserContext, type Page } from "playwright"
import { root } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import { setup } from "./support"

async function shot(page: Page, name: string) {
  const shots = process.env.REMY_SCREENSHOT_DIR || process.env.REMY_PHASE3_SHOTS
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: join(shots, name), animations: "disabled" })
}

async function sample(page: Page, selector: string) {
  const handle = await page.locator(selector).elementHandle()
  assert.ok(handle)
  const buffer = await handle.screenshot()
  return page.evaluate(async (bytes) => {
    const blob = new Blob([new Uint8Array(bytes)], { type: "image/png" })
    const bitmap = await createImageBitmap(blob)
    const canvas = document.createElement("canvas")
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const ctx = canvas.getContext("2d")!
    ctx.drawImage(bitmap, 0, 0)
    const insetX = Math.max(10, Math.round(bitmap.width * 0.12))
    const insetY = Math.max(10, Math.round(bitmap.height * 0.18))
    const tl = ctx.getImageData(insetX, insetY, 1, 1).data
    const br = ctx.getImageData(bitmap.width - insetX, bitmap.height - insetY, 1, 1).data
    const mid = ctx.getImageData(Math.round(bitmap.width / 2), Math.round(bitmap.height / 2), 1, 1).data
    const edgeL = ctx.getImageData(1, Math.round(bitmap.height / 2), 1, 1).data
    const edgeR = ctx.getImageData(bitmap.width - 2, Math.round(bitmap.height / 2), 1, 1).data
    const innerR = ctx.getImageData(bitmap.width - 10, Math.round(bitmap.height / 2), 1, 1).data
    return {
      tl: [tl[0], tl[1], tl[2]],
      br: [br[0], br[1], br[2]],
      mid: [mid[0], mid[1], mid[2]],
      edgeL: [edgeL[0], edgeL[1], edgeL[2]],
      edgeR: [edgeR[0], edgeR[1], edgeR[2]],
      innerR: [innerR[0], innerR[1], innerR[2]],
    }
  }, [...buffer])
}

describe("卡片表面与属性浮窗", () => {
  let dist: string, browser: Browser
  before(async () => {
    dist = mkdtempSync(join(tmpdir(), "remy-surface-"))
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
    let context: BrowserContext | undefined
    let server: ReturnType<typeof listen> | undefined
    t.after(async () => {
      await context?.close()
      if (server?.listening) await new Promise<void>((resolve) => server!.close(() => resolve()))
    })
    const api = setup(t, true)
    server = listen(api.db, 0, dist)
    await once(server, "listening")
    const addr = server.address()
    assert.ok(addr && typeof addr !== "string")
    context = await browser.newContext({
      baseURL: "http://127.0.0.1:" + addr.port,
      viewport: { width: 1600, height: 960 },
    })
    const page = await context.newPage()
    context.setDefaultTimeout(10000)
    return { ...api, page }
  }

  it("双主题、三档渐变、115° 取样、极端 HEX、完成态、画布描边外移与 376px 浮窗", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "表面项目", color: "violet" }, 201)
    const nodes = []
    const specs = [
      { title: "待定长条", urgency: 0, importance: 0 },
      { title: "很低长条", urgency: 1, importance: 1 },
      { title: "低长条", urgency: 2, importance: 2 },
      { title: "中长条", urgency: 3, importance: 3 },
      { title: "高长条", urgency: 4, importance: 5 },
      { title: "很高长条", urgency: 5, importance: 5 },
      { title: "紧急长条", urgency: 6, importance: 6 },
      { title: "项目默认卡", cardColor: null },
      { title: "自定义卡", cardColor: "tangerine", cardWash: "deeper" },
      { title: "减淡卡", cardColor: "info", cardWash: "fade" },
      { title: "极端色卡", cardColor: "#00FF00" },
    ]
    for (const [index, spec] of specs.entries()) {
      nodes.push(await req("POST", "/nodes", {
        nodeKind: "task",
        projectId: project.id,
        title: spec.title,
        x: 60 + (index % 4) * 310,
        y: 80 + Math.floor(index / 4) * 150,
        importance: spec.importance ?? 2,
        urgency: spec.urgency ?? 2,
        cardColor: spec.cardColor,
        cardWash: spec.cardWash,
      }, 201))
    }
    let done = await req("POST", "/nodes", {
      nodeKind: "task", projectId: project.id, title: "完成卡", cardColor: "success", x: 60, y: 540,
    }, 201)
    for (const stage of ["plan", "review_plan", "coding", "review", "testing", "human_accept", "completed"]) {
      done = await req("POST", "/streams/" + done.streamId + "/stage", {
        expectedStageRevision: done.stageRevision,
        action: stage === "completed" ? "accept" : "advance",
        toStage: stage,
      })
    }

    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: 1 }))
    }, project.id)
    await page.emulateMedia({ reducedMotion: "reduce" })

    for (const dark of [false, true]) {
      await page.emulateMedia({ colorScheme: dark ? "dark" : "light" })
      await page.goto("/canvas")
      await page.waitForFunction((v) => document.documentElement.classList.contains("dark") === v, dark)
      const custom = page.getByTestId("rf__node-" + nodes[8].id).locator(".flow-face")
      await custom.waitFor()
      const faceSel = `[data-testid="rf__node-${nodes[8].id}"] .flow-face`
      const pixels = await sample(page, `[data-testid="rf__node-${nodes[8].id}"] .signal-paint`)
      const luma = (rgb: number[]) => rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11
      assert.ok(Math.abs(luma(pixels.tl) - luma(pixels.br)) > 1, JSON.stringify(pixels))
      const paint = await page.locator(faceSel).evaluate((el) => {
        const layer = el.querySelector(".signal-paint") ?? el
        const style = getComputedStyle(layer)
        return {
          image: style.backgroundImage,
          start: style.getPropertyValue("--signal-start").trim(),
          end: style.getPropertyValue("--signal-end").trim(),
          project: style.getPropertyValue("--project-tone").trim() || getComputedStyle(el).getPropertyValue("--project-tone").trim(),
          tone: style.getPropertyValue("--tone").trim() || getComputedStyle(el).getPropertyValue("--tone").trim(),
        }
      })
      assert.match(paint.image, /115deg/)
      assert.ok(pixels.tl[2] > pixels.br[2], "115° 应从左侧项目紫过渡到右侧蜜橘 " + JSON.stringify({ pixels, paint }))
      assert.ok(pixels.br[0] > pixels.tl[0], "右侧应更接近卡片主色 " + JSON.stringify(pixels))
      assert.ok(["#8B5CF6", "#A78BFA"].includes(paint.project.toUpperCase()), paint.project)
      assert.ok(["#EA7125", "#FF9D56"].includes(paint.tone.toUpperCase()), paint.tone)
      const edgeDelta = Math.abs(pixels.edgeR[0] - pixels.innerR[0])
        + Math.abs(pixels.edgeR[1] - pixels.innerR[1])
        + Math.abs(pixels.edgeR[2] - pixels.innerR[2])
      assert.ok(edgeDelta > 2, "1px 渐变内边框应与内侧填充可区分 " + JSON.stringify(pixels))
      await custom.click()
      const outline = await custom.evaluate((el) => getComputedStyle(el).outlineOffset)
      assert.equal(outline, "1px")
      await page.keyboard.press("Escape")
      await shot(page, dark ? "canvas-dark.png" : "canvas-light.png")

      await page.goto("/board?project=" + project.id)
      await page.locator(".task-card").first().waitFor()
      await shot(page, dark ? "board-dark.png" : "board-light.png")

      const card = page.locator(`[data-value="${nodes[6].id}"] .task-card`)
      await card.getByRole("button", { name: /卡片属性/ }).click()
      const panel = page.getByRole("dialog", { name: "卡片属性" })
      await panel.waitFor()
      await panel.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)))
      const width = (await panel.boundingBox())!.width
      assert.ok(Math.abs(width - 376) < 2, "popover width " + width)
      const pad = panel.getByRole("group", { name: "拖动调整重要度和紧急度" })
      const label = await pad.getByText("P2 · 重要").boundingBox()
      const tick = await pad.getByText("6", { exact: true }).last().boundingBox()
      assert.ok(label && tick && label.x > tick.x + tick.width, "象限文字应避开纵轴刻度")
      const follow = panel.getByRole("radio", { name: "跟随项目（默认）" })
      assert.ok(await follow.isChecked())
      assert.ok(await follow.evaluate((el) => {
        const style = getComputedStyle(el)
        return style.backgroundImage.includes("linear-gradient") && style.boxShadow !== "none"
      }), "跟随项目应显示斜线和双环选中态")
      await panel.getByRole("radio", { name: "蜜橘" }).waitFor()
      await shot(page, dark ? "popover-dark.png" : "popover-light.png")
      await page.keyboard.press("Escape")
    }

    await page.goto("/board?project=" + project.id)
    const completed = page.locator(`[data-value="${done.id}"] .task-card`)
    await completed.waitFor()
    assert.equal(await completed.evaluate((el) => getComputedStyle(el).opacity), "0.85")
    await page.goto("/canvas")
    const extreme = page.getByTestId("rf__node-" + nodes[10].id).locator(".flow-face")
    const tone = await extreme.evaluate((el) => getComputedStyle(el).getPropertyValue("--tone").trim())
    assert.notEqual(tone.toUpperCase(), "#00FF00")
    const washes = await Promise.all(["deeper", "fade", null].map(async (wash, index) => {
      const id = [nodes[8].id, nodes[9].id, nodes[7].id][index]
      return page.getByTestId("rf__node-" + id).locator(".flow-face").evaluate((el) =>
        getComputedStyle(el).getPropertyValue("--wash-start").trim())
    }))
    assert.equal(new Set(washes).size, 3)

    const pendingCard = page.getByTestId("rf__node-" + nodes[0].id)
    await pendingCard.locator(".flow-face").dblclick()
    await page.locator(".canvas-inspector").getByRole("button", { name: "属性" }).click()
    const pendingPad = page.getByRole("group", { name: "拖动调整重要度和紧急度" })
    await pendingPad.waitFor()
    const knob = pendingPad.locator("span.rounded-full").last()
    const knobBox = await knob.boundingBox()
    const padBox = await pendingPad.boundingBox()
    assert.ok(knobBox && padBox)
    assert.ok(knobBox.x >= padBox.x - 12 && knobBox.y + knobBox.height <= padBox.y + padBox.height + 12, "待定圆钮不应被裁切")
    await page.keyboard.press("Escape")
  })

  it("自选色连续 input 只在最终 change 保存一次，Esc 取消四象限拖动后松手不发 PATCH", async (t) => {
    const { page, req } = await workbench(t)
    const project = await req("POST", "/projects", { name: "配色保存", color: "blue" }, 201)
    const task = await req("POST", "/nodes", {
      nodeKind: "task", title: "调色卡", projectId: project.id, importance: 3, urgency: 3, x: 80, y: 140,
    }, 201)
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom: 1 }))
    }, project.id)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/canvas")
    const face = page.getByTestId("rf__node-" + task.id).locator(".flow-face")
    await face.getByRole("button", { name: "卡片属性 · 调色卡" }).click()
    const panel = page.getByRole("dialog", { name: "卡片属性" })
    await panel.waitFor()
    const patches: string[] = []
    page.on("request", (request) => {
      if (request.method() === "PATCH" && request.url().endsWith("/nodes/" + task.id)) {
        patches.push(request.postData() ?? "")
      }
    })
    const color = panel.getByLabel("自选卡片颜色")
    await color.evaluate((el: HTMLInputElement) => {
      for (const value of ["#111111", "#22aa44", "#3366ff"]) {
        el.value = value
        el.dispatchEvent(new Event("input", { bubbles: true }))
      }
      el.value = "#ab12cd"
      el.dispatchEvent(new Event("change", { bubbles: true }))
    })
    await face.locator('[data-card-color="#AB12CD"], [data-card-color="#ab12cd"]').waitFor()
    assert.equal(patches.length, 1)
    assert.match(patches[0], /ab12cd/i)
    assert.equal((await req("GET", "/nodes/" + task.id)).node.cardColor.toLowerCase(), "#ab12cd")
    const undo = page.waitForResponse((r) => r.url().includes("/api/history/undo") && r.request().method() === "POST")
    await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z")
    assert.ok((await undo).ok())
    assert.equal((await req("GET", "/nodes/" + task.id)).node.cardColor, null)

    await face.getByRole("button", { name: "卡片属性 · 调色卡" }).click()
    await panel.waitFor()
    const pad = panel.getByRole("group", { name: "拖动调整重要度和紧急度" })
    const rect = (await pad.boundingBox())!
    const before = patches.length
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width - 8, rect.y + 8, { steps: 4 })
    await page.keyboard.press("Escape")
    await page.mouse.up()
    await page.waitForTimeout(200)
    assert.equal(patches.length, before)
    assert.deepEqual(
      [(await req("GET", "/nodes/" + task.id)).node.importance, (await req("GET", "/nodes/" + task.id)).node.urgency],
      [3, 3],
    )
  })
})
