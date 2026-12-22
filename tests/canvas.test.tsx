import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { join } from "node:path"
import { root } from "../apps/server/src/db"
import { coveredInsets, panelWidths, type Workbench } from "../apps/web/src/app/workbench-state"
import { edgeFlows, isExecuting } from "../apps/web/src/features/canvas/kitchen-edge"
import { CARD_HEIGHT, CARD_ROW_HEIGHT, CARD_WIDTH, mergePosition, type Canvas, type Edge, type Frame, type WorkNode } from "../packages/shared/src"
import { publishCanvasSelection } from "../apps/web/src/lib/canvas-selection"
import { beginLayoutSave, canvasPath, canvasQuery, saveFrameEdit } from "../apps/web/src/lib/use-canvas"
import { resolveFocus } from "../apps/web/src/features/canvas/menu-design-canvas"
import { createGestureOverlay } from "../apps/web/src/features/canvas/use-canvas-gestures"
import { groupCanvasLayers, readLayerExpansion } from "../apps/web/src/features/dock/canvas-layers"
import { freezeAction, SelectionBar } from "../apps/web/src/features/canvas/selection-bar"
import { MarkdownPreview } from "../apps/web/src/components/markdown"
import { Drafts } from "../apps/web/src/lib/drafts"
import { Inspector } from "../apps/web/src/features/inspector/inspector-shell"
import { ApiFailure, client } from "../apps/web/src/lib/api"
import { hitFrame, movedMembers } from "../apps/web/src/lib/geometry"
import { setup, snapshot } from "./support"
const web = createRequire(join(root, "apps/web/package.json"))
describe("5 · 画布布局、正文并发与 Markdown", () => {
  it("仅开放未归档的执行阶段 Task 点火，选中边及指向执行 Task 的派生边流动", () => {
    const task = { nodeKind: "task", stage: "coding", status: "open", archivedAt: null } as const
    for (const stage of ["coding", "review", "testing"] as const) assert.ok(isExecuting({ ...task, stage }))
    for (const change of [{ stage: "plan" }, { stage: "clarify" }, { status: "completed" }, { nodeKind: "note" }, { archivedAt: "yesterday" }] as const)
      assert.equal(isExecuting({ ...task, ...change }), false)
    const active = new Set(["target"])
    const edge = { relation: "derive", targetNodeId: "target" } as Edge
    assert.ok(edgeFlows(edge, false, active))
    assert.equal(edgeFlows({ ...edge, targetNodeId: "other" }, false, active), false)
    assert.equal(edgeFlows({ ...edge, relation: "reference" }, false, active), false)
    assert.ok(edgeFlows({ ...edge, relation: "reference" }, true, active))
  })
  it("左右面板实际宽度遵守单开和双开上限", () => {
    assert.deepEqual(panelWidths(800, true), { left: 382, right: 382, cap: 382 })
    assert.deepEqual(panelWidths(768, false), { left: 540, right: 560, cap: 744 })
    assert.equal(panelWidths(1440, false).left, 667.2)
    assert.equal(panelWidths(2000, false).left, 760)
    assert.equal(panelWidths(510, false).left, 486)
  })
  it("卡旁详情保留 Dock 和画布宽度，抽屉按真实表面避让", () => {
    const wb = { dock: { side: "right", collapsed: true }, scratchpad: { open: false } } as Workbench
    assert.equal(coveredInsets(wb, false, 1440, false).right, 88)
    assert.equal(coveredInsets(wb, false, 1440, true).right, 584)
    wb.inspectorWidth = 700
    assert.equal(coveredInsets(wb, false, 1440, true).right, 724)
  })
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
    assert.equal(drafts.read(n).value.bodyMd, "第二稿")
    assert.equal(drafts.read(n).revision, 3)
    const saved = (await req("GET", "/nodes/" + n.id)).node
    drafts.receive(saved)
    assert.equal(drafts.read(n).revision, 1)
    await req("PATCH", "/nodes/" + n.id, {
      bodyMd: "另一位编辑",
      expectedBodyRevision: 3,
    })
    drafts.edit(saved, { bodyMd: "本地草稿" })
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

describe("图层选择与框内联编辑", () => {
  it("数量为零的分类结束聚焦，显式 ID 和有匹配的分类等待卡片挂载", () => {
    const focus = { space: "none", seq: 1 }
    const data = { frames: [], nodes: [{ id: "a", nodeKind: "idea" }] } as unknown as Canvas
    const mounted = new Set<string>()
    assert.deepEqual(resolveFocus({ ...focus, kind: "requirement" }, data, mounted), [])
    assert.equal(resolveFocus({ ...focus, ids: ["later"] }, data, mounted), null)
    assert.equal(resolveFocus({ ...focus, kind: "topic" }, data, mounted), null)
    mounted.add("a")
    assert.deepEqual(resolveFocus({ ...focus, ids: ["a"] }, data, mounted), ["a"])
    assert.equal(resolveFocus({ ...focus, ids: ["a", "later"] }, data, mounted), null)
  })

  it("相同 ID 集合复用快照，清除与删除已选项更新订阅值", () => {
    const empty = publishCanvasSelection([])
    const both = publishCanvasSelection(["a", "b", "a"])
    assert.deepEqual([...both], ["a", "b"])
    assert.equal(publishCanvasSelection(["b", "a"]), both)
    const remaining = publishCanvasSelection(["b"])
    assert.notEqual(remaining, both)
    assert.deepEqual([...remaining], ["b"])
    assert.equal(publishCanvasSelection([]), empty)
  })

  it("框、成员与无框卡片均按纵坐标、横坐标、ID 排序", () => {
    const item = (id: string, x: number, y: number) => ({ id, x, y })
    const frames = [item("c", 1, 1), item("b", 1, 1), item("a", 2, 0)] as Frame[]
    const nodes = [
      { ...item("z", 0, 1), canvasFrameId: "b" },
      { ...item("y", 0, 1), canvasFrameId: "b" },
      { ...item("x", 8, 0), canvasFrameId: "b" },
      { ...item("d", 2, 0), canvasFrameId: null },
      { ...item("e", 1, 0), canvasFrameId: "removed" },
    ] as WorkNode[]
    const { groups, unframed } = groupCanvasLayers({ frames, nodes })
    assert.deepEqual(groups.map(({ frame, members }) => [frame.id, members.map((n) => n.id)]),
      [["a", []], ["b", ["x", "y", "z"]], ["c", []]])
    assert.deepEqual(unframed.map((n) => n.id), ["e", "d"])
  })

  it("损坏或不可读的展开记忆回退到默认，正常对象仅采纳布尔值", (t) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, "localStorage", previous)
      else Reflect.deleteProperty(globalThis, "localStorage")
    })
    let stored: string | null = null
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem(key: string) {
        assert.equal(key, "remy.layers.test")
        if (stored === "denied") throw new Error("Storage unavailable")
        return stored
      },
    } })
    for (stored of [null, "{", "null", "[]", "42", "denied"]) assert.deepEqual(readLayerExpansion("test"), {})
    stored = '{"open":true,"closed":false,"invalid":"false","nested":{}}'
    assert.deepEqual(readLayerExpansion("test"), { open: true, closed: false })
  })

  it("冻结只接受全部开放，解冻只接受全部显式冻结的节点", () => {
    const open = { status: "open", cryoOverride: "none" } as WorkNode
    const frozen = { ...open, status: "snoozed", cryoOverride: "frozen" } as WorkNode
    assert.equal(freezeAction([open, open]), "freeze")
    assert.equal(freezeAction([frozen]), "unfreeze")
    for (const group of [[], [open, frozen], [{ ...frozen, cryoOverride: "none" }], [{ ...open, status: "merged" }]] as WorkNode[][])
      assert.equal(freezeAction(group), null)
  })

  it("单卡、多卡、框卡混选、空框和多框提供各自的内联操作", () => {
    const node = { id: "a", projectId: "p", status: "open", nodeKind: "idea" } as WorkNode
    const frame = { id: "f", title: "框", styleVariant: "default" } as Frame
    const noop = () => {}
    const render = (nodes: WorkNode[], frames: Frame[], members: WorkNode[] = []) => {
      const props = { space: "p", nodes, frames, members, focusTitle: 0, titleFocused: noop,
        edit: noop, focus: noop, duplicate: noop, kitchen: noop, evolve: async () => {}, archive: async () => {} }
      return web("react-dom/server").renderToStaticMarkup(web("react").createElement(SelectionBar, props)) as string
    }
    const actions = (html: string, present: string[], absent: string[]) => {
      for (const label of present) assert.ok(html.includes(label), label)
      for (const label of absent) assert.ok(!html.includes(label), label)
    }
    const single = ["编辑", "聚焦", "复制", "归档"]
    actions(render([node], []), [...single, "冻结", "拆分", "快捷 Task"], ["删除框", "更多操作"])
    actions(render([{ ...node, nodeKind: "requirement" }], []), single, ["执行浮窗", "拆分"])
    actions(render([{ ...node, nodeKind: "task" }], []), [...single, "去后厨看板"], ["快捷 Task"])
    actions(render([node, { ...node, id: "b" }], [frame]), ["2 张卡片", "合并为需求", "冻结"], ["归档", "删除框", "矩形框标题"])
    actions(render([node, { ...node, id: "b", projectId: null }], []), ["2 张卡片"], ["合并为需求"])
    actions(render([node], [frame]), ["1 张卡片", "编辑", "冻结"], ["归档", "删除框", "矩形框标题"])
    actions(render([], [frame]), ["矩形框标题", "标准", "反转", "轻量", "删除框"], ["冻结", "解冻"])
    actions(render([], [frame], [node]), ["矩形框标题", "冻结"], ["归档"])
    actions(render([], [frame, { ...frame, id: "g" }]), ["2 个框"], ["冻结", "删除框", "矩形框标题"])
  })

  it("延迟的框改名不会打断冻结后的画布刷新，旧 GET 仍合并新框名", async (t) => {
    const { req, make } = setup(t)
    const frame: Frame = await req("POST", "/frames", { title: "原名", x: 0, y: 0, width: 360, height: 240 }, 201)
    const member = await make("idea", "待冻结")
    const original: Canvas = await req("PATCH", "/canvas/layout", { space: "none", frames: [], nodes: [
      { id: member.id, x: 10, y: 20, frameId: frame.id, expectedLayoutRevision: member.layoutRevision },
    ] })
    const query = canvasQuery("none")
    client.setQueryData(query.queryKey, original)
    t.after(() => client.clear())
    const rename = Promise.withResolvers<Response>()
    const refresh = Promise.withResolvers<Response>()
    t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
      if (url === "/api/frames/" + frame.id && init.method === "PATCH") return rename.promise
      assert.equal(url, "/api" + canvasPath("none"))
      assert.equal(init.method, "GET")
      return refresh.promise
    })
    const saving = saveFrameEdit("none", frame, { title: "定稿" })
    await req("POST", "/evolution/freeze", { nodeIds: [member.id] })
    const reading = client.fetchQuery(query)
    const frozen = await req("GET", canvasPath("none"))
    rename.resolve(Response.json(await req("PATCH", "/frames/" + frame.id, { title: "定稿" })))
    await saving
    refresh.resolve(Response.json(frozen))
    await reading
    const cached = client.getQueryData<Canvas>(query.queryKey)!
    assert.equal(cached.frames[0].title, "定稿")
    assert.equal(cached.nodes[0].status, "snoozed")
    assert.equal(cached.nodes[0].canvasFrameId, frame.id)
  })

  it("同框逐项串行保存，布局回包保留待存元数据，失败回滚到最后成功的值", async (t) => {
    const { req } = setup(t)
    const frame: Frame = await req("POST", "/frames", { title: "原框", x: 0, y: 0, width: 400, height: 300 }, 201)
    const original: Canvas = await req("GET", "/canvas?space=none")
    const key = [canvasPath("none")]
    const other = [canvasPath("other")]
    client.setQueryData(key, original)
    client.setQueryData(other, original)
    t.after(() => client.clear())
    const sent: object[] = []
    const responses: ((response: Response) => void)[] = []
    t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
      assert.equal(url, "/api/frames/" + frame.id)
      assert.equal(init.method, "PATCH")
      sent.push(JSON.parse(String(init.body)))
      return new Promise<Response>((resolve) => responses.push(resolve))
    })
    const read = () => client.getQueryData<Canvas>(key)!.frames[0]
    const first = saveFrameEdit("none", frame, { title: "一稿" })
    const style = saveFrameEdit("none", frame, { styleVariant: "inverse" })
    const second = saveFrameEdit("none", frame, { title: "二稿" })
    const third = saveFrameEdit("none", frame, { title: "三稿" })
    await Promise.resolve()
    assert.deepEqual(sent, [{ title: "一稿" }])
    const layout = { ...original, frames: [{ ...frame, x: 120, width: 490, layoutRevision: 9 }] }
    const applyLayout = beginLayoutSave("none")
    applyLayout(layout)
    assert.equal(read().title, "三稿")
    assert.equal(read().styleVariant, "inverse")
    responses[0](Response.json({ ...frame, title: "一稿" }))
    await first
    assert.equal(read().title, "三稿")
    assert.deepEqual(sent[1], { styleVariant: "inverse" })
    responses[1](Response.json({ ...frame, styleVariant: "inverse" }))
    await style
    assert.deepEqual(sent[2], { title: "二稿" })
    const reject = () => Response.json({ error: { code: "error", message: "保存失败" } }, { status: 503 })
    responses[2](reject())
    await second
    assert.equal(read().title, "三稿")
    assert.deepEqual(sent[3], { title: "三稿" })
    responses[3](reject())
    await third
    assert.deepEqual(read(), { ...layout.frames[0], title: "一稿", styleVariant: "inverse" })
    assert.ok(client.getQueryState(key)?.isInvalidated)
    applyLayout({ ...original, frames: [{ ...frame, x: 230, layoutRevision: 10 }] })
    assert.equal(read().title, "一稿")
    assert.equal(read().styleVariant, "inverse")
    assert.equal(read().x, 230)
    const laterLayout = beginLayoutSave("none")
    laterLayout({ ...layout, frames: [{ ...layout.frames[0], title: "其他客户端改名" }] })
    assert.equal(read().title, "其他客户端改名")
    assert.deepEqual(client.getQueryData(other), original)
  })

  it("冻结刷新期间把框名改走再改回，迟到 GET 不会恢复中间名", async (t) => {
    const { req, make } = setup(t)
    const frame: Frame = await req("POST", "/frames", { title: "原名", x: 0, y: 0, width: 360, height: 240 }, 201)
    const member = await make("idea", "待冻结")
    const original: Canvas = await req("PATCH", "/canvas/layout", { space: "none", frames: [], nodes: [
      { id: member.id, x: 10, y: 20, frameId: frame.id, expectedLayoutRevision: member.layoutRevision },
    ] })
    const query = canvasQuery("none")
    client.setQueryData(query.queryKey, original)
    t.after(() => client.clear())
    const refresh = Promise.withResolvers<Response>()
    t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
      if (url === "/api/frames/" + frame.id && init.method === "PATCH") {
        const body = JSON.parse(String(init.body))
        return req("PATCH", "/frames/" + frame.id, body).then((saved) => Response.json(saved))
      }
      assert.equal(url, "/api" + canvasPath("none"))
      assert.equal(init.method, "GET")
      return refresh.promise
    })
    const reading = client.fetchQuery(query)
    await saveFrameEdit("none", frame, { title: "中间名" })
    await req("POST", "/evolution/freeze", { nodeIds: [member.id] })
    const midSnapshot = await req("GET", canvasPath("none"))
    assert.equal(midSnapshot.frames[0].title, "中间名")
    await saveFrameEdit("none", { ...frame, title: "中间名" }, { title: "原名" })
    refresh.resolve(Response.json(midSnapshot))
    await reading
    const cached = client.getQueryData<Canvas>(query.queryKey)!
    assert.equal(cached.frames[0].title, "原名")
    assert.equal(cached.nodes[0].status, "snoozed")
  })

  it("缩放回包确认后、画布重渲染前开始拖动，仍保留新宽高，失败则立即清除", () => {
    const base = {
      nodes: [],
      edges: [],
      progress: {},
      frames: [{ id: "f1", title: "框", styleVariant: "default", x: 10, y: 20, width: 360, height: 240, zIndex: 1, layoutRevision: 1 }],
    } as unknown as Canvas
    const overlay = createGestureOverlay()
    overlay.record({ frames: [{ id: "f1", x: 10, y: 20, width: 480, height: 320, expectedLayoutRevision: 1 }], nodes: [] })
    // Save resolved before React delivered the updated canvas prop.
    overlay.settled(true, false)
    assert.deepEqual(
      [overlay.apply(base).frames[0].width, overlay.apply(base).frames[0].height],
      [480, 320],
    )
    // Once React delivers updated data with no pending writes, sync clears the overlay.
    overlay.sync(false)
    assert.deepEqual(
      [overlay.apply(base).frames[0].width, overlay.apply(base).frames[0].height],
      [360, 240],
    )
    // Failed saves clear immediately when no writes remain pending.
    overlay.record({ frames: [{ id: "f1", x: 10, y: 20, width: 520, height: 340, expectedLayoutRevision: 1 }], nodes: [] })
    overlay.settled(false, false)
    assert.deepEqual(
      [overlay.apply(base).frames[0].width, overlay.apply(base).frames[0].height],
      [360, 240],
    )
  })

  it("归档较早的子 Task 后继续派生新卡，会复用空行而不与剩余子卡重叠", async (t) => {
    const { req } = setup(t)
    const reqNode = await req("POST", "/nodes", { nodeKind: "requirement", title: "主需求", x: 100, y: 100 }, 201)
    const childA = await req("POST", `/requirements/${reqNode.id}/tasks`, { title: "子卡 A" }, 201)
    const childB = await req("POST", `/requirements/${reqNode.id}/tasks`, { title: "子卡 B" }, 201)
    await req("DELETE", `/nodes/${childA.id}`)
    const childC = await req("POST", `/requirements/${reqNode.id}/tasks`, { title: "子卡 C" }, 201)
    assert.notEqual(childC.y, childB.y)
    assert.equal(childC.y, childA.y)
    assert.equal(childC.x, childB.x)
  })

  it("合并预览连续避让同空间节点，坐标与正式创建的需求一致", async (t) => {
    const { req } = setup(t)
    const create = (x: number, y: number) => req("POST", "/nodes", { nodeKind: "idea", x, y, title: "议题" }, 201)
    const sources = [await create(80, 40), await create(360, 240)]
    const x = 360 + CARD_WIDTH + 32
    const y = 40 + 80
    await create(x + 10, y + CARD_ROW_HEIGHT)
    await create(x, y)
    await create(x + CARD_WIDTH, y + 2 * CARD_ROW_HEIGHT)
    const canvas: Canvas = await req("GET", "/canvas?space=none")
    const preview = mergePosition(sources, canvas.nodes)
    assert.deepEqual(preview, { x, y: y + 2 * CARD_ROW_HEIGHT })
    const target = await req("POST", "/evolution/merge", {
      sourceIds: sources.map((node) => node.id), title: "合并需求",
    }, 201)
    assert.deepEqual({ x: target.x, y: target.y }, preview)
  })

  it("五类节点实测高度不超过共享上限，LOD 两侧外框和连接点保持稳定", async (t) => {
    const { mkdtempSync, rmSync } = await import("node:fs")
    const { tmpdir } = await import("node:os")
    const { join } = await import("node:path")
    const { once } = await import("node:events")
    const { chromium } = await import("playwright")
    const { listen } = await import("../apps/server/src/routes/listen")
    const dist = mkdtempSync(join(tmpdir(), "remy-canvas-lod-"))
    t.after(() => rmSync(dist, { recursive: true, force: true }))
    const web = join(root, "apps/web")
    const vite = createRequire(join(web, "package.json"))("vite")
    await vite.build({ root: web, logLevel: "silent", build: { outDir: dist } })
    const { db, req } = setup(t)
    const project = await req("POST", "/projects", { name: "高度测量", icon: "⚡", color: "blue" }, 201)
    const titles = {
      idea: "一条需要完整展示的超长议题标题用于测量节点高度",
      proposal: "一条需要完整展示的超长提案标题用于测量节点高度",
      requirement: "一条需要完整展示的超长需求标题用于测量节点高度",
      task: "一条需要完整展示的超长任务标题用于测量节点高度",
      note: "一条需要完整展示的超长便签标题用于测量节点高度",
    } as const
    const ids: Record<string, string> = {}
    let x = 40
    for (const [kind, title] of Object.entries(titles)) {
      const node = await req("POST", "/nodes", {
        projectId: project.id, nodeKind: kind, title, bodyMd: "摘要一行用于完整档次行测量",
        x, y: 80, importance: 3, urgency: 3,
      }, 201)
      ids[kind] = node.id
      x += CARD_WIDTH + 40
    }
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
    await page.addInitScript((id) => {
      localStorage.setItem("remy.space", id)
      const zoom = Number(new URLSearchParams(location.search).get("zoom")) || 1
      localStorage.setItem("remy.viewport." + id, JSON.stringify({ x: 0, y: 0, zoom }))
    }, project.id)
    const measure = async (zoom: number) => {
      await page.waitForFunction((scale) => {
        const viewport = document.querySelector(".react-flow__viewport")
        return viewport && Math.abs(new DOMMatrix(getComputedStyle(viewport).transform).a - scale) < 0.0001 &&
          document.querySelectorAll(".flow-tile .signal-row").length === 5
      }, zoom)
      await page.evaluate(() => document.fonts.ready)
      const tiles = await page.locator(".flow-tile").evaluateAll((items, scale) => items.map((tile) => {
        const box = tile.getBoundingClientRect()
        const [left, right] = ["left", "right"].map((side) => {
          const rect = tile.parentElement!.querySelector(".react-flow__handle-" + side)!.getBoundingClientRect()
          return [(rect.x + rect.width / 2 - box.x) / scale, (rect.y + rect.height / 2 - box.y) / scale]
        })
        const row = tile.querySelector<HTMLElement>(".signal-row")!
        return {
          kind: tile.getAttribute("data-kind")!, height: box.height / scale, width: box.width / scale,
          natural: tile.querySelector<HTMLElement>(".flow-face")!.offsetHeight,
          left, right, lod: row.dataset.lod,
          meta: getComputedStyle(row.querySelector(".signal-meta")!).visibility,
          project: row.innerText.includes("⚡"),
          pillWidth: row.querySelector<HTMLElement>("[data-urgency]")!.offsetWidth,
          priority: getComputedStyle(row.querySelector(".signal-priority")!).visibility,
          badges: row.querySelectorAll("[data-slot=badge]").length,
          actions: row.querySelector<HTMLElement>(".signal-actions")!.inert,
          title: row.querySelector<HTMLElement>(".task-title")!.innerText,
          kindIcon: row.querySelector(".sr-only")?.previousElementSibling?.matches("svg.lucide"),
        }
      }), zoom)
      assert.equal(tiles.length, 5)
      for (const tile of tiles) {
        const lod = zoom < 0.6
        assert.ok(tile.height > CARD_HEIGHT && tile.height <= 82 && tile.natural <= 82, JSON.stringify(tile))
        assert.ok(Math.abs(tile.width - CARD_WIDTH) < 1)
        assert.equal(tile.lod, lod ? "true" : undefined)
        assert.equal(tile.meta, lod ? "hidden" : "visible")
        assert.equal(tile.project, false)
        assert.equal(tile.pillWidth, 12)
        assert.equal(tile.priority, lod ? "hidden" : "visible")
        assert.equal(tile.badges, 1)
        assert.equal(tile.actions, lod)
        assert.equal(tile.title, titles[tile.kind as keyof typeof titles])
        assert.ok(!tile.kindIcon)
      }
      return tiles
    }
    const url = "/canvas?project=" + project.id
    await page.goto(url)
    const full = await measure(1)
    await page.goto(url + "&zoom=0.59")
    const low = await measure(0.59)
    await page.getByRole("button", { name: "放大", exact: true }).click()
    const high = await measure(0.59 * 1.2)
    await page.getByRole("button", { name: "缩小", exact: true }).click()
    const back = await measure(0.59)
    await page.goto(url + "&zoom=0.60")
    const threshold = await measure(0.6)
    for (const tiles of [low, high, back, threshold]) {
      for (const item of tiles) {
        const base = full.find((tile) => tile.kind === item.kind)!
        assert.equal(item.natural, base.natural)
        assert.ok(Math.abs(item.height - base.height) < 0.5)
        for (const side of ["left", "right"] as const) {
          assert.ok(Math.abs(item[side][0] - base[side][0]) < 0.5)
          assert.ok(Math.abs(item[side][1] - base[side][1]) < 0.5)
        }
      }
    }
    await page.close()
  })
})
