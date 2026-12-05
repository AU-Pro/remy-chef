import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { join } from "node:path"
import { root } from "../apps/server/src/db"
import { MarkdownPreview } from "../apps/web/src/components/markdown"
import { Drafts } from "../apps/web/src/lib/drafts"
import { Inspector } from "../apps/web/src/features/inspector/inspector-shell"
import { ApiFailure, client } from "../apps/web/src/lib/api"
import { hitFrame, movedMembers } from "../apps/web/src/lib/geometry"
import { setup, snapshot } from "./support"
const web = createRequire(join(root, "apps/web/package.json"))
describe("5 · 画布布局、正文并发与 Markdown", () => {
  it("重叠命中、框和成员共同拖动、缩放保留世界坐标、混合冲突整批回滚", async (t) => {
    const { req, make, db } = setup(t)
    const makeFrame = (title: string) =>
      req(
        "POST",
        "/frames",
        { title, x: 0, y: 0, width: 400, height: 300 },
        201,
      )
    const f = await makeFrame("底层"),
      top = await makeFrame("上层"),
      n = await make("proposal", "成员")
    assert.equal(hitFrame([top, f], { x: 10, y: 10 }), top.id)
    assert.equal(hitFrame([f, top], { x: 600, y: 10 }), null)
    const nLayout = {
      id: n.id,
      x: 10,
      y: 15,
      frameId: top.id,
      expectedLayoutRevision: 1,
    }
    const save = (frames: any[], nodes: any[], code = 200) =>
      req("PATCH", "/canvas/layout", { space: "none", frames, nodes }, code)
    let canvas = await save([], [nLayout])
    const delta = new Map([[top.id, { x: 100, y: 80 }]])
    const pos = movedMembers(
      canvas.nodes,
      delta,
      new Map([[n.id, { x: 110, y: 95 }]]),
    )
    assert.deepEqual([...pos.values()], [{ x: 110, y: 95 }])
    const moved = {
      id: top.id,
      x: 100,
      y: 80,
      width: 400,
      height: 300,
      expectedLayoutRevision: 1,
    }
    canvas = await save(
      [moved],
      [{ ...nLayout, ...pos.get(n.id), expectedLayoutRevision: 2 }],
    )
    const before = snapshot(db)
    const stale = await save(
      [{ ...moved, width: 600, expectedLayoutRevision: 2 }],
      [{ ...nLayout, x: 999, expectedLayoutRevision: 2 }],
      409,
    )
    assert.equal(stale.error.code, "revision_conflict")
    assert.deepEqual(stale.error.details, canvas)
    assert.deepEqual(snapshot(db), before)
    canvas = await save(
      [{ ...moved, width: 600, expectedLayoutRevision: 2 }],
      [],
    )
    assert.equal(canvas.nodes[0].x, 110)
    assert.equal(canvas.nodes[0].layoutRevision, 3)
    await req("DELETE", "/frames/" + top.id)
    const current = (await req("GET", "/nodes/" + n.id)).node
    assert.equal(current.canvasFrameId, null)
    assert.equal(current.layoutRevision, 4)
    assert.equal(current.x, 110)
    assert.equal(current.y, 95)
    assert.equal(current.lastProgressAt, n.lastProgressAt)
  })
  it("新输入串行保存，旧版本保留草稿，覆盖仍检查版本", async (t) => {
    const { make, req } = setup(t),
      n = await make("note", "正文")
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r)),
      sent: number[] = [],
      errors: unknown[] = []
    const drafts = new Drafts(
      async (id, v, rev) => {
        sent.push(rev)
        if (sent.length === 1) await gate
        const response = await setupRequest(id, v, rev)
        if (response.error)
          throw new ApiFailure(409, response.error.code, "冲突")
        return response
      },
      () => {},
      (e) => errors.push(e),
    )
    let expect = 200
    const setupRequest = (id: string, v: unknown, rev: number) =>
      req(
        "PATCH",
        "/nodes/" + id,
        { ...(v as object), expectedBodyRevision: rev },
        expect,
      )
    drafts.receive(n)
    drafts.edit(n, { bodyMd: "第一稿" })
    const pending = drafts.flush(n.id)
    drafts.edit(n, { bodyMd: "第二稿" })
    void drafts.flush(n.id)
    release()
    await pending
    assert.deepEqual(sent, [1, 2])
    await req("PATCH", "/nodes/" + n.id, {
      bodyMd: "另一位编辑",
      expectedBodyRevision: 3,
    })
    drafts.edit(n, { bodyMd: "本地草稿" })
    expect = 409
    await drafts.flush(n.id)
    assert.equal(drafts.entries.get(n.id)?.conflict, true)
    assert.equal(drafts.entries.get(n.id)?.value.bodyMd, "本地草稿")
    await drafts.flush(n.id)
    assert.equal(sent.length, 3)
    const latest = (await req("GET", "/nodes/" + n.id)).node
    await req("PATCH", "/nodes/" + n.id, {
      bodyMd: "另一位又更新了",
      expectedBodyRevision: 4,
    })
    await drafts.resolve(latest, true)
    assert.equal(errors.length, 2)
    expect = 200
    await drafts.resolve((await req("GET", "/nodes/" + n.id)).node, true)
    assert.equal((await req("GET", "/nodes/" + n.id)).node.bodyMd, "本地草稿")
  })
  it("草稿读取无副作用，重载后接受较低版本、关闭只回收干净草稿", async (t) => {
    const { make } = setup(t),
      n = await make("note", "示例")
    const drafts = new Drafts(
      async () => n,
      () => {},
      () => {},
    )
    drafts.read(n)
    assert.equal(drafts.entries.size, 0)
    drafts.receive({ ...n, title: "编辑过的示例", bodyRevision: 3 })
    assert.equal(drafts.receive(n).value.title, n.title)
    assert.equal(drafts.read(n).revision, 1)
    drafts.discardClean(n.id)
    assert.equal(drafts.entries.size, 0)
    drafts.receive(n)
    drafts.edit(n, { title: "未保存" })
    drafts.discardClean(n.id)
    assert.equal(drafts.read(n).value.title, "未保存")
    drafts.clear()
    assert.equal(drafts.entries.size, 0)
    assert.equal(drafts.read(n).value.title, n.title)
  })
  it("关闭编辑器会完成正在进行的保存并回收草稿", async (t) => {
    const { make } = setup(t),
      n = await make("note", "正文")
    let saved!: (result: typeof n) => void
    const drafts = new Drafts(
      () =>
        new Promise((resolve) => {
          saved = resolve
        }),
      () => {},
      () => {},
    )
    drafts.edit(n, { title: "更新" })
    const pending = drafts.flush(n.id)
    drafts.close(n.id)
    assert.ok(drafts.entries.has(n.id))
    saved({ ...n, bodyRevision: 2 })
    await pending
    assert.equal(drafts.entries.size, 0)
  })
  it("详情面板从透明和 8px 位移开始渲染", () => {
    const react = web("react")
    const markup = web("react-dom/server").renderToStaticMarkup(
      react.createElement(
        web("@tanstack/react-query").QueryClientProvider,
        { client },
        react.createElement(Inspector, { id: "preview", task: false }),
      ),
    )
    assert.match(markup, /<aside[^>]*opacity:0;transform:translateX\(8px\)/)
  })
  it("渲染原始 HTML 与危险链接时没有可执行内容", () => {
    const html = web("react-dom/server").renderToStaticMarkup(
      web("react").createElement(MarkdownPreview, {
        text: "<script>alert(1)</script>\n\n<img src=x onerror=alert(2)>\n\n[链接](javascript:alert)\n\n**保留格式**",
      }),
    )
    assert.doesNotMatch(html, /<script|<img|javascript:|onerror=/i)
    assert.match(html, /<strong>保留格式<\/strong>/)
  })
})
