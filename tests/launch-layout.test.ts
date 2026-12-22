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
import { png, setup } from "./support"

async function bounds(locator: Locator) {
  const rect = await locator.boundingBox()
  assert.ok(rect)
  return rect
}

it("核对 T3 长内容时，标题和确认操作始终可达", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "remy-launch-layout-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const web = join(root, "apps/web")
  const vite = createRequire(join(web, "package.json"))("vite")
  const dist = join(dir, "dist")
  await vite.build({ root: web, logLevel: "silent", build: { outDir: dist } })
  const { db, req, upload } = setup(t, { dbPath: join(dir, "layout.sqlite") })
  const project = await req("POST", "/projects", {
    name: "采购清单", description: "按周汇总各门店的采购需求。", t3ProjectId: "test-kitchen",
  }, 201)
  const response = await upload(png, { "content-type": "image/png" })
  assert.equal(response.status, 201)
  const { url } = await response.json()
  const source = await req("POST", "/nodes", {
    nodeKind: "requirement", projectId: project.id, title: "核对门店报表",
    bodyMd: "![原始报表](" + url + ")\n\n汇总数量必须与各门店合计相符。",
  }, 201)
  const task = await req("POST", "/requirements/" + source.id + "/tasks", {
    title: "校验每周汇总",
    bodyMd: [
      "## 检查重复项", "按门店、日期和食材去重。",
      "```\n" + "long_column_name".repeat(60) + "\n```",
      "核对门店的原始数量，并检查异常记录。".repeat(300),
    ].join("\n\n"),
  }, 201)

  const browser = await chromium.launch()
  const server = listen(db, 0, dist)
  t.after(async () => {
    await browser.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")

  const viewports = [
    { width: 1440, height: 1000 },
    { width: 1024, height: 400 },
    { width: 390, height: 700 },
  ]
  for (const viewport of viewports) {
    await t.test(`${viewport.width} × ${viewport.height}`, async (t) => {
      const mobile = viewport.width === 390
      const page = await browser.newPage({
        baseURL: "http://127.0.0.1:" + address.port, viewport, reducedMotion: "reduce",
        hasTouch: mobile, colorScheme: mobile ? "dark" : "light",
      })
      t.after(() => page.close())
      page.setDefaultTimeout(8000)
      const writes: string[] = []
      await page.route("**/api/**", (route) => {
        if (route.request().method() === "GET") return route.continue()
        writes.push(route.request().url())
        return route.abort()
      })
      await page.goto("/board")
      await page.getByRole("button", { name: "发送到 T3 · " + task.title }).click()
      const dialog = page.getByRole("dialog", { name: "确认派发到 T3" })
      const fields = dialog.getByRole("region", { name: "执行设置" })
      const review = dialog.getByRole("region", { name: "交接内容" })
      const heading = dialog.getByRole("heading", { name: "确认派发到 T3" })
      const confirm = dialog.getByRole("button", { name: "用 Codex 派发" })
      await review.getByRole("heading", { name: "检查重复项" }).waitFor()
      await review.getByText(project.description).waitFor()
      await review.getByText("上游需求", { exact: true }).waitFor()
      await fields.getByLabel("本次需求").waitFor()
      await fields.getByLabel("工作树起点").waitFor()
      await page.evaluate(() => document.fonts.ready)
      if (process.env.REMY_LAUNCH_SHOTS) {
        await dialog.screenshot({ path: join(process.env.REMY_LAUNCH_SHOTS, viewport.width + ".png") })
      }

      const frame = await bounds(dialog)
      const left = await bounds(fields)
      const right = await bounds(review)
      const title = await bounds(heading)
      const submit = await bounds(confirm)
      const inset = await dialog.evaluate((el) => {
        const style = getComputedStyle(el)
        return parseFloat(style.paddingRight) + parseFloat(style.borderRightWidth)
      })
      assert.ok(frame.x >= 0 && frame.x + frame.width <= viewport.width)
      assert.ok(Math.abs(frame.x + frame.width - inset - (submit.x + submit.width)) < 1)
      assert.ok(title.y >= 0 && submit.y + submit.height <= viewport.height)
      for (const region of [dialog, fields, review]) {
        assert.ok(await region.evaluate((el) => el.scrollWidth <= el.clientWidth), String(region))
      }
      if (mobile) {
        assert.ok(right.y >= left.y + left.height)
      } else {
        assert.equal(frame.width, Math.min(viewport.width - 32, 1040))
        assert.ok(right.x >= left.x + left.width && right.y === left.y)
        const originalRight = (left.width + right.width) * 9 / 20
        assert.ok(Math.abs(originalRight - right.width - 20) < 0.1)
        assert.ok(right.height <= 680 && right.height > 0)
        assert.ok(await review.evaluate((el) => el.scrollHeight > el.clientHeight))
      }

      const end = review.getByText("汇总数量必须与各门店合计相符。")
      await end.scrollIntoViewIfNeeded()
      await review.getByRole("img", { name: "原始报表" }).evaluate((img: HTMLImageElement) => img.decode())
      const lastLine = await bounds(end)
      assert.ok(lastLine.y > title.y && lastLine.y + lastLine.height <= submit.y)
      if (!mobile) {
        const scrolled = await review.evaluate((el) => el.scrollTop)
        assert.ok(scrolled > 0)
        assert.equal(await fields.evaluate((el) => el.scrollTop), 0)
        if (viewport.height === 400) {
          await fields.getByLabel("工作树起点").scrollIntoViewIfNeeded()
          assert.ok(await fields.evaluate((el) => el.scrollTop > 0))
          assert.equal(await review.evaluate((el) => el.scrollTop), scrolled)
        }
      }
      assert.deepEqual(await bounds(heading), title)
      assert.deepEqual(await bounds(confirm), submit)
      await dialog.getByRole("button", { name: "编辑项目" }).click()
      const editor = page.getByRole("dialog", { name: "编辑项目" })
      await editor.getByLabel("项目说明").waitFor()
      assert.ok((await bounds(editor)).width <= 560)
      assert.equal(await editor.getByRole("region", { name: "交接内容" }).count(), 0)
      await editor.getByRole("button", { name: "取消" }).click()
      await review.waitFor()
      await dialog.getByRole("button", { name: "取消" }).click()
      await dialog.waitFor({ state: "hidden" })
      assert.deepEqual(writes, [])
    })
  }
})
