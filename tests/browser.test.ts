import assert from "node:assert/strict"
import { once } from "node:events"
import { rmSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { after, before, describe, it, type TestContext } from "node:test"
import type { Canvas, LayoutPatch, Project } from "../packages/shared/src"
import { chromium, type Browser, type Locator, type Page } from "playwright"
import { root } from "../apps/server/src/db"
import { listen } from "../apps/server/src/routes/listen"
import { setup, snapshot, temp } from "./support"

/** Base UI Select: open the trigger by its label, then choose the option. */
async function pick(page: Page, label: string, option: string) {
  await page.getByLabel(label, { exact: true }).click()
  await page.getByRole("option", { name: option, exact: true }).click()
  await page.getByRole("listbox").waitFor({ state: "hidden" })
}
const shown = async (trigger: Locator) => (await trigger.innerText()).trim()

describe("8 · 浏览器工作台交互", () => {
  let dist: string, browser: Browser
  before(async () => {
    dist = temp()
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
    const api = setup(t, true)
    const server = listen(api.db, 0, dist)
    await once(server, "listening")
    const addr = server.address()
    assert.ok(addr && typeof addr !== "string")
    const baseURL = "http://127.0.0.1:" + addr.port
    const page = await browser.newPage({
      baseURL,
      viewport: { width: 1600, height: 960 },
    })
    page.setDefaultTimeout(8000)
    t.after(async () => {
      await page.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })
    return { ...api, page }
  }

  it("跨列预览后在标题处松手，顺序回到原状且移动请求为零", async (t) => {
    const { page, db, req } = await workbench(t)
    const original = (await req("GET", "/board?track=global&filter=all")).tasks.find((n: { title: string }) => n.title === "准备周五复盘提纲")
    await req("PATCH", "/nodes/" + original.id, { cardColor: "primary" })
    const writes: string[] = []
    page.on("request", (r) => {
      if (
        r.method() === "POST" &&
        new URL(r.url()).pathname === "/api/board/moves"
      )
        writes.push(r.postData() ?? "")
    })
    await page.goto("/board")
    const board = page.locator('[data-slot="kanban"]')
    const handle = board.getByRole("button", {
      name: "拖动准备周五复盘提纲",
      exact: true,
    })
    await handle.waitFor()
    const lists = () =>
      board
        .locator('[data-slot="kanban-column"]')
        .evaluateAll((cols) =>
          cols.map((c) =>
            [...c.querySelectorAll('[data-slot="kanban-item"]')].map((n) =>
              n.getAttribute("data-value"),
            ),
          ),
        )
    const before = await lists(),
      database = snapshot(db)
    const target = board.locator('[data-value="global_plan"]')
    const point = async (locator: Locator) => {
      const box = await locator.boundingBox()
      assert.ok(box)
      return [box.x + box.width / 2, box.y + box.height / 2] as const
    }
    await page.mouse.move(...(await point(handle)))
    await page.mouse.down()
    await page.mouse.move(...(await point(target.locator(".lane"))), {
      steps: 12,
    })
    await target
      .getByRole("button", { name: "拖动准备周五复盘提纲", exact: true })
      .waitFor()
    const overlay = page.locator(".task-card[inert]")
    assert.equal(await overlay.count(), 1)
    assert.equal(await overlay.locator('[data-slot="kanban-item-handle"]').count(), 0)
    assert.equal(await overlay.evaluate((el) => getComputedStyle(el).borderColor),
      await target.evaluate((el) => getComputedStyle(el).borderColor))
    await page.mouse.move(
      ...(await point(page.getByRole("heading", { name: "后厨看板" }))),
      { steps: 8 },
    )
    await page.mouse.up()
    await page.locator('[data-slot="kanban"][data-dragging="false"]').waitFor()
    assert.deepEqual(await lists(), before)
    assert.deepEqual(writes, [])
    assert.deepEqual(snapshot(db), database)
  })

  it("单行顶栏按可用宽度降级，左右整高导航收放时图标锚点固定", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left", navCollapsed: false })
    await page.goto("/board")
    const dock = page.getByRole("navigation", { name: "工作台导航" })
    const header = page.locator(".pipeline-header")
    const icon = dock.getByRole("button", { name: "后厨看板", exact: true }).locator("svg")
    await icon.waitFor()
    const center = () =>
      icon.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return r.x + r.width / 2
      })
    for (const side of ["left", "right"]) {
      const original = await center()
      for (const [name, width] of [
        ["折叠浮栏", 64],
        ["展开工作台导航", 272],
      ] as const) {
        await dock.getByRole("button", { name }).click()
        await page.waitForFunction(
          (w) => document.querySelector(".workbench-dock")?.getBoundingClientRect().width === w,
          width,
        )
        const rect = (await dock.boundingBox())!
        assert.equal(rect.y, 12)
        assert.equal(rect.height, 936)
        assert.equal(await center(), side === "left" ? rect.x + 32 : rect.x + width - 32)
        assert.ok(Math.abs((await center()) - original) <= 1)
      }
      if (side === "left") {
        await dock.getByLabel("停靠到右侧").click()
        await page.locator('nav[data-side="right"]').waitFor()
      }
    }
    for (const [width, labels, bar, prefix] of [
      [1600, true, true, true],
      [1100, false, true, true],
      [905, false, false, true],
      [790, false, false, false],
    ] as const) {
      await page.setViewportSize({ width, height: 960 })
      const box = (await header.boundingBox())!
      assert.equal(box.height, 56)
      assert.equal(box.y, 12)
      assert.equal(await header.locator(".pipeline-label").first().isVisible(), labels)
      assert.equal(await header.locator(".pipeline-bar").isVisible(), bar)
      assert.equal(await header.locator(".pipeline-ring").isVisible(), !bar)
      assert.equal(await header.locator(".pipeline-prefix").isVisible(), prefix)
      assert.equal(await header.evaluate((el) => getComputedStyle(el).overflow), "visible")
      assert.equal(
        await header.locator("h1").evaluate((el) => getComputedStyle(el).whiteSpace),
        "nowrap",
      )
    }
  })

  it("双业务面板随桌面宽度避让顶栏，拉宽后回到顶线", async (t) => {
    const { page } = await workbench(t)
    await page.goto("/board")
    await page.getByRole("button", { name: "整理三种开场样例", exact: true }).click()
    await page.getByRole("complementary", { name: "Task 详情" }).waitFor()
    await page.keyboard.press("Control+j")
    await page.getByRole("complementary", { name: "MD 写入板" }).waitFor()
    for (const [width, top] of [
      [800, 80],
      [1600, 12],
    ] as const) {
      await page.setViewportSize({ width, height: 900 })
      await page.waitForFunction((y) => {
        const left = document
          .querySelector('aside[aria-label="MD 写入板"]')
          ?.getBoundingClientRect()
        const right = document.querySelector("aside.inspector")?.getBoundingClientRect()
        return left && right && left.top === y && right.top === y && left.right <= right.left
      }, top)
    }
  })

  it("六色泳道与卡片在两种主题下显示，快捷改色和详情改色共享保存结果", async (t) => {
    const { page, req, make } = await workbench(t)
    await req(
      "POST",
      "/board/columns",
      { scope: "global", name: "玫瑰列", colorToken: "destructive" },
      201,
    )
    const task = await make("task", "调色测试")
    await page.goto("/board")
    const item = page.locator(`[data-slot=kanban-item][data-value="${task.id}"]`)
    const card = item.locator(".task-card")
    const colors = ["岩雾", "薰衣草", "天青", "琥珀", "薄荷", "玫瑰"]
    for (const dark of [false, true]) {
      await page.emulateMedia({ colorScheme: dark ? "dark" : "light" })
      await page.waitForFunction(
        (v) => document.documentElement.classList.contains("dark") === v,
        dark,
      )
      await card.waitFor()
      const lanes = await page
        .locator("[data-slot=kanban-column]")
        .evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor))
      assert.equal(new Set(lanes).size, 6)
      assert.ok(lanes.every((c) => c !== "rgba(0, 0, 0, 0)"))
      await item.hover()
      await item.getByLabel("设置卡片背景色 · 调色测试").click()
      const picker = page.locator('[data-slot="popover-content"]')
      const paint = () =>
        card.evaluate((el) => [
          getComputedStyle(el).backgroundColor,
          getComputedStyle(el).borderColor,
        ])
      const surfaces = new Set<string>()
      for (const [i, name] of colors.entries()) {
        const radio = picker.getByRole("radio", { name, exact: true })
        await radio.click()
        await page.waitForFunction(
          (label) =>
            document.querySelector<HTMLInputElement>(
              `[data-slot=popover-content] input[aria-label="${label}"]`,
            )?.checked,
          name,
        )
        const [bg, border] = await paint()
        surfaces.add(bg)
        if (i === 0) {
          const laneBorder = await item.evaluate(
            (el) => getComputedStyle(el.closest("[data-slot=kanban-column]")!).borderColor,
          )
          assert.equal(border, laneBorder)
        }
      }
      assert.equal(surfaces.size, 6)
      await page.keyboard.press("Escape")
      await picker.waitFor({ state: "hidden" })
      await item.getByRole("button", { name: "调色测试", exact: true }).click()
      const inspector = page.getByRole("complementary", { name: "Task 详情" })
      const selected = inspector.getByRole("radio", { name: "玫瑰" })
      assert.equal(await selected.isChecked(), true)
      const response = page.waitForResponse(
        (r) => r.url().endsWith("/nodes/" + task.id) && r.request().method() === "PATCH",
      )
      await inspector.getByRole("radio", { name: "默认" }).click()
      assert.equal((await (await response).json()).cardColor, null)
      await page.keyboard.press("Escape")
      await inspector.waitFor({ state: "hidden" })
      assert.equal((await paint())[0], dark ? "rgb(27, 30, 35)" : "rgb(255, 255, 255)")
    }
  })

  it("完成卡保留颜色边框，聚焦其他需求时只应用一次淡化", async (t) => {
    const { page, req, make } = await workbench(t)
    const parent = await make("requirement", "另一组")
    await req("POST", "/requirements/" + parent.id + "/tasks", { title: "未完成子项" }, 201)
    let done = await req(
      "POST",
      "/nodes",
      { title: "已完成的调色任务", nodeKind: "task", cardColor: "success" },
      201,
    )
    for (const stage of [
      "plan",
      "review_plan",
      "coding",
      "review",
      "testing",
      "human_accept",
      "completed",
    ]) {
      done = await req("POST", "/streams/" + done.streamId + "/stage", {
        expectedStageRevision: done.stageRevision,
        action: stage === "completed" ? "accept" : "advance",
        toStage: stage,
      })
    }
    await page.goto("/board")
    const card = page.locator(`[data-value="${done.id}"] .task-card`)
    for (const dark of [false, true]) {
      await page.emulateMedia({ colorScheme: dark ? "dark" : "light" })
      await page.waitForFunction(
        (v) => document.documentElement.classList.contains("dark") === v,
        dark,
      )
      await card.waitFor()
      const paint = await card.evaluate((el) => {
        const s = getComputedStyle(el)
        const ctx = document.createElement("canvas").getContext("2d")!
        ctx.fillStyle = s.backgroundColor
        ctx.fillRect(0, 0, 1, 1)
        return {
          bg: Array.from(ctx.getImageData(0, 0, 1, 1).data),
          opacity: s.opacity,
          edge: s.borderColor,
          laneEdge: getComputedStyle(el.closest("[data-slot=kanban-column]")!).borderColor,
          decoration: getComputedStyle(el.querySelector(".task-title")!).textDecorationLine,
        }
      })
      assert.deepEqual(paint.bg, dark ? [28, 42, 41, 255] : [244, 247, 245, 255])
      assert.equal(paint.opacity, "0.85")
      assert.equal(paint.edge, paint.laneEdge)
      assert.equal(paint.decoration, "line-through")
      await pick(page, "按需求聚焦", "另一组")
      await page.waitForFunction((id) => {
        const card = document.querySelector(`[data-value="${id}"] .task-card`)
        return (
          card &&
          getComputedStyle(card).opacity === "0.4" &&
          getComputedStyle(card.parentElement!).opacity === "1"
        )
      }, done.id)
      await page.getByRole("button", { name: "退出聚焦" }).click()
      await page.waitForFunction(
        (id) =>
          getComputedStyle(document.querySelector(`[data-value="${id}"] .task-card`)!).opacity ===
          "0.85",
        done.id,
      )
    }
  })

  it("连续请求表单逐个出现，退出时保留文字且第二次提交只创建一个 Task", async (t) => {
    const { page, req } = await workbench(t)
    await page.goto("/board")
    const trigger = page.getByRole("button", { name: "新建 Task", exact: true })
    await trigger.evaluate((el) => {
      el.click()
      el.click()
    })
    const dialog = page.getByRole("dialog", { name: "新建 Task" })
    const first = await dialog.elementHandle()
    assert.ok(first)
    await page.keyboard.press("Escape")
    await page.waitForFunction((el) => !el.isConnected, first)
    await dialog.getByRole("textbox").fill("队列中的任务")
    await dialog.getByRole("button", { name: "创建 Task" }).click()
    await page.getByRole("complementary", { name: "Task 详情" }).waitFor()
    assert.equal(
      (await req("GET", "/board?track=global&filter=all")).tasks.filter(
        (n: { title: string }) => n.title === "队列中的任务",
      ).length,
      1,
    )
  })

  it("嵌套确认初始聚焦取消，Esc 退场保留内容、归还焦点并遵循减少动态效果", async (t) => {
    const { page } = await workbench(t)
    await page.goto("/board")
    const prefs = page.getByRole("dialog", { name: "工作台设置" })
    for (const reduced of [false, true]) {
      await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" })
      await page.getByRole("button", { name: "工作台设置" }).click()
      const trigger = prefs.getByRole("button", { name: "清空示例" })
      await trigger.click()
      const alert = page.getByRole("alertdialog")
      await alert.waitFor()
      await page.waitForFunction(() => document.activeElement?.textContent === "取消")
      await page.keyboard.press("Control+j")
      assert.equal(await page.locator('aside[aria-label="MD 写入板"]').count(), 0)
      const exit = await alert.evaluate(async (el) => {
        // Record styles at the actual close commit, before automation round trips.
        return await new Promise<{
          popup: string
          backdrop: string
          delay: string
          blur: string
          title: string
          elapsed: number
        }>((resolve) => {
          const obs = new MutationObserver(() => {
            if (!el.hasAttribute("data-closed")) return
            obs.disconnect()
            const bg = document.querySelector('[data-slot="alert-dialog-overlay"]')!
            const start = performance.now()
            const styles = {
              popup: getComputedStyle(el).animationDuration,
              backdrop: getComputedStyle(bg).animationDuration,
              delay: getComputedStyle(bg).animationDelay,
              blur: getComputedStyle(bg).backdropFilter,
              title: el.textContent ?? "",
            }
            const end = new MutationObserver(() => {
              if (!el.isConnected) {
                end.disconnect()
                resolve({ ...styles, elapsed: performance.now() - start })
              }
            })
            end.observe(document.body, { childList: true, subtree: true })
          })
          obs.observe(el, { attributes: true })
          el.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
          )
        })
      })
      assert.equal(exit.popup, reduced ? "0.12s" : "0.22s")
      assert.equal(exit.backdrop, reduced ? "0.12s" : "0.18s")
      assert.equal(exit.delay, reduced ? "0s" : "0.04s")
      assert.equal(exit.blur, reduced ? "none" : "blur(4px)")
      assert.match(exit.title, /清空示例/)
      assert.ok(exit.elapsed >= (reduced ? 95 : 190), String(exit.elapsed))
      assert.equal(await trigger.evaluate((el) => el === document.activeElement), true)
      await page.keyboard.press("Escape")
      await prefs.waitFor({ state: "hidden" })
    }
  })

  it("方向键连按合并为一次版本保存，移动矩形框时成员一起移动并在刷新后保留", async (t) => {
    const { page, req } = await workbench(t)
    const p = (await req("GET", "/projects")).find(
      (p: Project) => p.name === "UGC 写作助手",
    )
    const read = (): Promise<Canvas> => req("GET", "/canvas?space=" + p.id)
    const initial = await read()
    const frame = initial.frames.find((f) => f.title === "选题与提案")!
    const members = initial.nodes.filter((n) => n.canvasFrameId === frame.id)
    assert.equal(members.length, 4)
    await page.addInitScript(
      (id) => localStorage.setItem("remy.space", id),
      p.id,
    )
    await page.goto("/canvas")
    const item = (id: string) => page.getByTestId("rf__node-" + id)
    await item(frame.id).locator(".frame-handle").click()
    await item(frame.id).focus()
    const requests: LayoutPatch[] = []
    page.on("request", (r) => {
      if (r.method() === "PATCH" && r.url().endsWith("/api/canvas/layout"))
        requests.push(r.postDataJSON())
    })
    const saved = () =>
      page.waitForResponse(
        (r) => r.url().endsWith("/api/canvas/layout") && r.status() === 200,
      )
    const frameSaved = saved()
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("ArrowRight")
    await frameSaved
    assert.equal(requests.length, 1)
    assert.equal(
      requests[0].frames[0].expectedLayoutRevision,
      frame.layoutRevision,
    )
    assert.equal(requests[0].nodes.length, members.length)
    const persisted = await read()
    assert.equal(
      persisted.frames.find((n) => n.id === frame.id)!.x,
      frame.x + 10,
    )
    for (const member of members) {
      const current = persisted.nodes.find((n) => n.id === member.id)!
      assert.deepEqual(
        [current.x, current.canvasFrameId, current.layoutRevision],
        [member.x + 10, frame.id, member.layoutRevision + 1],
      )
    }
    await page.reload()
    const tile = item(members[0].id)
    await tile.click()
    await tile.focus()
    const nodeSaved = saved()
    await page.keyboard.press("ArrowDown")
    await nodeSaved
    await page.reload()
    await tile.waitFor()
    const position = await tile.evaluate((el) => {
      const matrix = new DOMMatrix(getComputedStyle(el).transform)
      return [matrix.m41, matrix.m42]
    })
    assert.deepEqual(position, [members[0].x + 10, members[0].y + 5])
    assert.equal(requests.length, 2)
    assert.equal(
      requests[1].nodes[0].expectedLayoutRevision,
      members[0].layoutRevision + 1,
    )
  })

  it("任务详情显示归档父需求且禁止跳转，普通与减少动态效果均可阅读", async (t) => {
    const { page, req, db } = await workbench(t)
    const id = db
      .prepare("SELECT id FROM nodes WHERE node_kind='requirement'")
      .get()!.id
    await req("DELETE", "/nodes/" + id)
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion })
      await page.goto("/board")
      await page
        .getByRole("button", { name: "整理三种开场样例", exact: true })
        .click()
      const inspector = page.locator("aside.inspector")
      const parent = inspector.getByRole("button", {
        name: "建立可复用的稿件结构（已归档）",
      })
      await parent.waitFor()
      assert.equal(await parent.isDisabled(), true)
      await page.waitForFunction(
        () =>
          getComputedStyle(document.querySelector("aside.inspector")!)
            .opacity === "1",
      )
      assert.doesNotMatch(await inspector.innerText(), /独立 Task/)
    }
  })

  it("清空和重载后，同一示例 ID 的编辑器显示新载入的正文", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left" })
    await page.goto("/board")
    const title = "准备周五复盘提纲"
    const seed = async (label: string) => {
      await page.getByRole("button", { name: "工作台设置" }).click()
      await page
        .getByRole("dialog")
        .getByRole("button", { name: label })
        .click()
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: label })
        .click()
      await page.getByRole("dialog").waitFor({ state: "hidden" })
    }
    for (const op of ["重载示例", "清空示例"]) {
      await page.getByRole("button", { name: title, exact: true }).click()
      const input = page
        .locator("aside.inspector")
        .getByLabel("标题", { exact: true })
      await input.fill("")
      await page.getByRole("status").filter({ hasText: "请填写标题" }).waitFor()
      await seed(op)
      if (op === "清空示例") await seed("重载示例")
      await page.getByRole("button", { name: title, exact: true }).click()
      await input.waitFor()
      assert.equal(await input.inputValue(), title)
      await page.getByLabel("关闭详情").click()
      await page.locator("aside.inspector").waitFor({ state: "hidden" })
    }
  })

  it("看板跟随工作空间、可切回全部项目；左栏展开保留详情，执行浮窗使用需求所属项目", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left", navCollapsed: false })
    const projects = await req("GET", "/projects")
    const ugc = projects.find((p: Project) => p.name === "UGC 写作助手")
    const canvasRequests: string[] = []
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/canvas")
        canvasRequests.push(r.url())
    })
    await page.goto("/board")
    const space = page.getByLabel("切换工作空间", { exact: true }),
      filter = page.getByLabel("项目筛选", { exact: true })
    await pick(page, "切换工作空间", "无项目")
    await page
      .getByRole("button", { name: "准备周五复盘提纲", exact: true })
      .waitFor()
    assert.equal(await shown(filter), "无项目")
    await pick(page, "切换工作空间", ugc.name)
    await page
      .getByRole("button", { name: "整理三种开场样例", exact: true })
      .waitFor()
    assert.equal(await shown(filter), ugc.name)
    await pick(page, "切换工作空间", "无项目")
    await pick(page, "项目筛选", "全部项目")
    await page
      .getByRole("button", { name: "整理三种开场样例", exact: true })
      .click()
    const inspector = page.locator("aside.inspector")
    await inspector
      .getByRole("button", { name: "建立可复用的稿件结构" })
      .waitFor()
    assert.deepEqual(canvasRequests, [])
    await page.getByLabel("折叠浮栏").click()
    const expand = page.getByRole("button", { name: "展开工作台导航" })
    assert.equal(await expand.getAttribute("type"), "button")
    await expand.click()
    await inspector
      .getByRole("button", { name: "建立可复用的稿件结构" })
      .click()
    await inspector.getByRole("button", { name: "执行浮窗" }).click()
    const mini = page.getByLabel("需求执行浮窗")
    await mini
      .getByRole("button", { name: "整理三种开场样例", exact: true })
      .waitFor()
    assert.equal(await mini.locator('[data-slot="kanban-item"]').count(), 2)
    assert.equal(await shown(space), "无项目")
  })


  it("检视器占用 Dock 一侧时 Dock 收起且无原生控件，Esc 关闭面板，弹窗关闭时播放退场动画", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "right", navCollapsed: false })
    await page.goto("/board")
    await page.getByRole("heading", { name: "后厨看板" }).waitFor()
    assert.equal(await page.locator("select, details, progress").count(), 0)
    const primary = page.getByRole("button", { name: "新建 Task", exact: true })
    const paint = () =>
      primary.evaluate((el) => {
        const s = getComputedStyle(el)
        return [s.backgroundColor, s.color]
      })
    assert.deepEqual(await paint(), ["rgb(109, 74, 255)", "rgb(255, 255, 255)"])

    const dock = page.locator('nav[aria-label="工作台导航"]')
    await page
      .getByRole("button", { name: "整理三种开场样例", exact: true })
      .click()
    const inspector = page.locator("aside.inspector")
    await inspector.getByRole("tablist").waitFor()
    await page.waitForFunction(
      () => document.querySelector('nav[aria-label="工作台导航"]')?.hasAttribute("inert"),
    )
    assert.equal(await dock.boundingBox(), null, "Dock 不得压在检视器上")
    await inspector.getByRole("button", { name: "收起面板并显示导航" }).click()
    await inspector.waitFor({ state: "hidden" })
    assert.equal(await dock.getAttribute("inert"), null)

    await page
      .getByRole("button", { name: "整理三种开场样例", exact: true })
      .click()
    await inspector.getByRole("tablist").waitFor()
    await page.keyboard.press("Escape")
    await inspector.waitFor({ state: "hidden" })

    await page.getByRole("button", { name: "工作台设置" }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByRole("button", { name: "重载示例" }).waitFor()
    await page.keyboard.press("Escape")
    await page.waitForSelector('[role="dialog"][data-ending-style]', { timeout: 300 })
    await dialog.waitFor({ state: "hidden" })

    await req("PATCH", "/settings", { theme: "dark" })
    await page.reload()
    await primary.waitFor()
    assert.deepEqual(await paint(), ["rgb(116, 84, 255)", "rgb(255, 255, 255)"])
  })

  it("MD 写入板输入后立即刷新内容仍在，并按二级标题批量转换为提案与 MD 矩形框", async (t) => {
    const { page, req } = await workbench(t)
    await page.setViewportSize({ width: 1024, height: 640 })
    const ugc = (await req("GET", "/projects")).find(
      (p: Project) => p.name === "UGC 写作助手",
    )
    await page.goto("/canvas")
    await page.getByRole("heading", { name: "菜品设计台" }).waitFor()
    await page.keyboard.press("Control+j")
    const pad = page.getByRole("complementary", { name: "MD 写入板" })
    const editor = pad.getByLabel("草稿正文")
    await editor.waitFor()
    const original = await editor.inputValue()
    assert.match(original, /## 新手最怕的第一句话/)
    await editor.fill(original + "\n\n刷新前的临时想法")
    await page.reload()
    await page.getByRole("heading", { name: "菜品设计台" }).waitFor()
    await page.keyboard.press("Control+j")
    await editor.waitFor()
    assert.match(await editor.inputValue(), /刷新前的临时想法/)
    await pad.getByRole("status").filter({ hasText: "已同步" }).waitFor()
    const synced = await req("GET", "/drafts/seed_draft_1")
    assert.match(synced.bodyMd, /刷新前的临时想法/)

    await pad.getByRole("button", { name: "转换为节点" }).click()
    const dialog = page.getByRole("dialog", { name: "转换为节点" })
    await dialog.getByRole("button", { name: "生成 3 个提案" }).click()
    await dialog.waitFor({ state: "hidden" })
    let draft = await req("GET", "/drafts/seed_draft_1")
    for (let i = 0; draft.status !== "converted" && i < 20; i++) {
      await new Promise((r) => setTimeout(r, 100))
      draft = await req("GET", "/drafts/seed_draft_1")
    }
    assert.equal(draft.status, "converted")
    assert.equal(draft.links.length, 3)
    assert.ok(draft.links.every((l: { nodeKind: string }) => l.nodeKind === "proposal"))
    const canvas: Canvas = await req("GET", "/canvas?space=" + ugc.id)
    const frame = canvas.frames.find((f) => f.title === "MD · " + draft.title)
    assert.ok(frame, "生成 MD 矩形框")
    assert.equal(
      canvas.nodes.filter((n) => n.canvasFrameId === frame.id).length,
      3,
    )
    await page.getByTestId("rf__node-" + frame.id).waitFor()
    await pad.getByText("已转换为 3 个提案").waitFor()
  })

  it("草稿转换保留手改预览、检查 50 条上限，延迟响应不会关闭另一篇草稿", async (t) => {
    const { page, req } = await workbench(t)
    const body = Array.from({ length: 51 }, (_, i) => "## 条目 " + i + "\n正文 " + i).join("\n")
    const second = await req("POST", "/drafts", { title: "第二篇草稿", bodyMd: body }, 201)
    await page.setViewportSize({ width: 1080, height: 900 })
    await page.goto("/board")
    await page.getByRole("heading", { name: "后厨看板" }).waitFor()
    await page.keyboard.press("Control+j")
    const pad = page.getByRole("complementary", { name: "MD 写入板" })
    const first = await req("GET", "/drafts/seed_draft_1")
    await pick(page, "选择草稿", first.title)
    const convert = pad.getByRole("button", { name: "转换为节点" })
    await convert.click()
    const dialog = page.getByRole("dialog", { name: "转换为节点" })
    await dialog.getByRole("radio", { name: "需求", exact: true }).check()
    await dialog.getByLabel("第 1 条标题").fill("保留这次修改")
    await dialog.getByRole("checkbox", { name: /包含 引用案例/ }).click()
    const submit = dialog.getByRole("button", { name: "生成 1 个需求和 2 个子 Task" })
    await req("PATCH", "/drafts/" + first.id, {
      bodyMd: first.bodyMd + "\n另一位编辑者补充",
      expectedRevision: first.revision,
    })
    await submit.click()
    await dialog.getByRole("alert").waitFor()
    assert.equal(await dialog.getByLabel("第 1 条标题").inputValue(), "保留这次修改")
    assert.equal(await dialog.getByLabel("第 2 条标题").isDisabled(), true)
    await dialog.getByRole("button", { name: "载入最新版本" }).click()

    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let posted!: () => void
    const received = new Promise<void>((resolve) => {
      posted = resolve
    })
    await page.route("**/api/drafts/" + first.id + "/convert", async (route) => {
      const payload = route.request().postDataJSON()
      assert.equal(payload.expectedRevision, first.revision + 1)
      assert.deepEqual(
        payload.items.map((r: { title: string }) => r.title),
        ["保留这次修改", "长稿拆成系列"],
      )
      const response = await route.fetch()
      posted()
      await gate
      await route.fulfill({ response })
    })
    await submit.click()
    await received
    await dialog.getByRole("button", { name: "取消" }).click()
    await dialog.waitFor({ state: "hidden" })
    await pick(page, "选择草稿", second.title)
    await convert.click()
    await dialog.getByText("一次最多转换 50 条，请减少勾选。").waitFor()
    const finished = page.waitForResponse((r) => r.url().endsWith(first.id + "/convert"))
    release()
    await finished
    await page.waitForLoadState("networkidle")
    assert.equal(await dialog.getByText("草稿 · 第二篇草稿").isVisible(), true)
    assert.equal(new URL(page.url()).pathname, "/board")
    assert.equal(await dialog.getByRole("button", { name: "生成 51 个提案" }).isDisabled(), true)
    await dialog.getByRole("checkbox", { name: "包含 条目 0", exact: true }).click()
    assert.equal(await dialog.getByRole("button", { name: "生成 50 个提案" }).isEnabled(), true)
    assert.equal((await req("GET", "/drafts/" + second.id)).status, "active")
  })

  it("移动端 Sheet 上的设置、确认和转换弹窗逐层返回，且跨过 767/768px 不丢状态", async (t) => {
    const { page, req } = await workbench(t)
    const dup = await req(
      "POST",
      "/drafts",
      { title: "同名段落冲突", bodyMd: "## 重复\n正文甲\n\n## 重复\n正文乙" },
      201,
    )
    await page.setViewportSize({ width: 390, height: 650 })
    await page.goto("/canvas")
    await page.getByRole("button", { name: "打开工作台导航" }).click()
    const nav = page.getByRole("dialog", { name: "工作台导航" })
    await nav.getByLabel("工作台设置").click()
    const prefs = page.getByRole("dialog", { name: "工作台设置" })
    await prefs.getByRole("button", { name: "重载示例" }).click()
    await page.getByRole("alertdialog").waitFor()
    await page.keyboard.press("Escape")
    await page.getByRole("alertdialog").waitFor({ state: "hidden" })
    await page.keyboard.press("Escape")
    await prefs.waitFor({ state: "hidden" })
    await nav.getByLabel("MD 写入板").click()
    const pad = page.getByRole("dialog", { name: "MD 写入板" })
    await pad.getByRole("button", { name: "转换为节点" }).click()
    const dialog = page.getByRole("dialog", { name: "转换为节点" })
    const preview = dialog.getByRole("button", { name: /预览 ·/ })
    assert.equal(await preview.getAttribute("aria-expanded"), "false")
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    await pad.getByRole("button", { name: "转换为节点" }).waitFor()
    await page.keyboard.press("Escape")
    await pad.waitFor({ state: "hidden" })

    // 768px ↔ 767px 跨越断点时，设置+确认与转换表单均保持状态不消失
    await page.setViewportSize({ width: 768, height: 800 })
    await page.getByRole("button", { name: "工作台设置" }).click()
    await prefs.getByRole("button", { name: "清空示例" }).click()
    await page.getByRole("alertdialog").waitFor()
    await page.setViewportSize({ width: 767, height: 800 })
    assert.equal(await page.getByRole("alertdialog").isVisible(), true)
    assert.equal(await page.locator('[data-slot="dialog-content"]').isVisible(), true)
    await page.keyboard.press("Escape")
    await page.getByRole("alertdialog").waitFor({ state: "hidden" })
    assert.equal(await prefs.isVisible(), true)
    await page.keyboard.press("Escape")
    await prefs.waitFor({ state: "hidden" })

    await page.setViewportSize({ width: 768, height: 800 })
    await page.keyboard.press("Control+j")
    await pick(page, "选择草稿", dup.title)
    await page.getByRole("complementary", { name: "MD 写入板" }).getByRole("button", { name: "转换为节点" }).click()
    await dialog.getByRole("radio", { name: "需求", exact: true }).check()
    await dialog.getByLabel("第 1 条标题").fill("甲的手改标题")
    await dialog.getByRole("checkbox", { name: "包含 重复", exact: true }).click()
    await page.setViewportSize({ width: 767, height: 800 })
    assert.equal(await dialog.getByRole("radio", { name: "需求", exact: true }).isChecked(), true)
    assert.equal(await dialog.getByLabel("第 1 条标题").inputValue(), "甲的手改标题")
    await page.setViewportSize({ width: 768, height: 800 })
    assert.equal(await dialog.getByLabel("第 1 条标题").inputValue(), "甲的手改标题")

    // 409 冲突后同名段落调换顺序，手改标题和勾选仍绑定到原正文甲
    await req("PATCH", "/drafts/" + dup.id, {
      bodyMd: "## 重复\n正文乙\n\n## 重复\n正文甲",
      expectedRevision: dup.revision,
    })
    let sentItems: { title: string; bodyMd: string }[] = []
    await page.route("**/api/drafts/" + dup.id + "/convert", async (route) => {
      sentItems = route.request().postDataJSON().items
      await route.continue()
    })
    await dialog.getByRole("button", { name: "生成 1 个需求和 1 个子 Task" }).click()
    await dialog.getByRole("alert").waitFor()
    await dialog.getByRole("button", { name: "载入最新版本" }).click()
    await dialog.getByRole("button", { name: "生成 1 个需求和 1 个子 Task" }).click()
    await dialog.waitFor({ state: "hidden" })
    assert.deepEqual(sentItems, [{ title: "甲的手改标题", bodyMd: "正文甲" }])
  })

  it("看板卡片回菜品设计台定位，画布 Task 卡去后厨看板并按需求聚焦", async (t) => {
    const { page, req } = await workbench(t)
    await req("PATCH", "/settings", { navDock: "left" })
    const board = await req("GET", "/board?track=global&filter=all")
    const task = board.tasks.find(
      (n: { title: string }) => n.title === "整理三种开场样例",
    )
    await page.goto("/board")
    await page
      .locator('[data-slot="kanban-item"]')
      .filter({ hasText: "整理三种开场样例" })
      .getByRole("button", { name: "回菜品设计台定位" })
      .click()
    await page.getByRole("heading", { name: "菜品设计台" }).waitFor()
    const node = page.getByTestId("rf__node-" + task.id)
    await node.waitFor()
    await page.waitForFunction((id) => {
      const r = document
        .querySelector(`[data-testid="rf__node-${id}"]`)
        ?.getBoundingClientRect()
      return !!r && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
    }, task.id)
    await node.getByRole("button", { name: "去后厨看板" }).click()
    await page.getByRole("heading", { name: "后厨看板" }).waitFor()
    await page.getByText("正在聚焦：建立可复用的稿件结构").waitFor()
    await page.getByRole("button", { name: "退出聚焦" }).click()
    await page.getByText("正在聚焦").waitFor({ state: "hidden" })
  })
})
