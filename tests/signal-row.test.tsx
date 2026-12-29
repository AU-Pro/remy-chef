import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { SignalRow } from "../apps/web/src/components/signal-row"
import { IconName, type WorkNode } from "../packages/shared/src"

const web = createRequire(new URL("../apps/web/package.json", import.meta.url))
const { createElement } = web("react")
const { renderToStaticMarkup: render } = web("react-dom/server")

const node = (patch: Partial<WorkNode> = {}): WorkNode => ({
  id: "n1", title: "整理周五采购清单", nodeKind: "task", projectId: "p1", projectName: "每周食谱",
  importance: 5, urgency: 5, cardColor: "info",
  attention: {
    needsMe: true, running: true, abnormal: false, pendingRequestCount: 1,
    stagePending: false, dispatchFailed: false, mainDispatched: true, stalledDays: 2,
  },
  ...patch,
} as WorkNode)

describe("SignalRow", () => {
  it("五类节点只显示自选图标，仅保留紧急度色条，优先级和状态可区分", () => {
    for (const kind of ["idea", "proposal", "requirement", "task", "note"] as const) {
      const html = render(createElement(SignalRow, { node: node({ nodeKind: kind, attention: null }) }))
      assert.doesNotMatch(html, /lucide/)
      assert.match(html, /data-card-color="info"/)
      assert.match(html, /data-urgency="5"/)
    }
    const html = render(createElement(SignalRow, {
      node: node({ icon: "rocket", iconColor: "#30cc22" }),
    }))
    assert.doesNotMatch(html, /🍳/)
    assert.match(html, /lucide-rocket/)
    assert.match(html, /#30cc22/)
    assert.doesNotMatch(html, /data-project-color|signal-bars/)
    assert.match(html, /P0/)
    assert.match(html, /data-card-color="info"/)
    assert.match(html, /需要我/)
    assert.doesNotMatch(html, /T3 运行中/)
    assert.match(html, /aria-label="整理周五采购清单"|title="整理周五采购清单"/)
    assert.match(html, /紧急度 5，很高/)
  })

  it("仅后厨把优先级放在右上角，紧急度用窄条并为注意标记与紧凑操作留空", () => {
    for (const [importance, urgency, label] of [[5, 4, "P0"], [2, 5, "P1"], [5, 2, "P2"], [6, 6, "S"], [2, 2, "P3"]] as const) {
      const task = node({ importance, urgency })
      const normal = render(createElement(SignalRow, { node: task }))
      assert.match(normal, /signal-priority[^"]*left-0/)
      assert.match(normal, /data-urgency=[^>]+w-3 top-5/)
      for (const actions of [null, createElement("button", { type: "button" }, "操作")]) {
        const board = render(createElement(SignalRow, { node: task, board: true, actions }))
        assert.match(board, /signal-priority[^"]*right-0/)
        assert.match(board, /data-urgency=[^>]+w-2 top-1.5/)
        assert.match(board, /pr-6/)
        assert.match(board, /需要我/)
        assert.ok(board.includes("优先级 " + label))
      }
    }
    const pending = render(createElement(SignalRow, { board: true, node: node({ importance: 0, urgency: 0 }) }))
    assert.doesNotMatch(pending, /signal-priority|pr-6/)
    assert.match(pending, /优先级 待定/)
    const urgent = render(createElement(SignalRow, { board: true, node: node({ importance: 0, urgency: 5 }) }))
    assert.match(urgent, /P1/)
  })

  it("图标白名单的所有选项均渲染为可调色的线条图标", () => {
    assert.ok(IconName.options.length >= 48)
    for (const icon of IconName.options) {
      const html = render(createElement(SignalRow, { node: node({ icon, iconColor: "#135abc", attention: null }) }))
      assert.match(html, /<svg[^>]*class="lucide[^>]*color:#135abc/, icon)
    }
  })

  it("LOD 隐藏徽标和操作但保留标题、卡色和紧急度", () => {
    const unassigned = node({ projectId: null, projectName: null })
    const full = render(createElement(SignalRow, { node: unassigned }))
    assert.doesNotMatch(full, /circle-dashed/)
    const html = render(createElement(SignalRow, {
      node: unassigned,
      lod: true,
      actions: createElement("button", { type: "button" }, "操作"),
    }))
    assert.match(html, /signal-priority[^"]*invisible/)
    assert.match(html, /整理周五采购清单/)
    assert.match(html, /data-card-color="info"/)
    assert.match(html, /invisible/)
  })
})
