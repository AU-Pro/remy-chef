import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { SignalRow } from "../apps/web/src/components/signal-row"
import type { Project, WorkNode } from "../packages/shared/src"

const web = createRequire(new URL("../apps/web/package.json", import.meta.url))
const { createElement } = web("react")
const { renderToStaticMarkup: render } = web("react-dom/server")

const node = (patch: Partial<WorkNode> = {}): WorkNode => ({
  id: "n1", title: "整理周五采购清单", nodeKind: "task", projectId: "p1", projectName: "每周食谱",
  importance: 2, urgency: 3, cardColor: "info",
  attention: {
    needsMe: true, running: true, abnormal: false, pendingRequestCount: 1,
    stagePending: false, dispatchFailed: false, mainDispatched: true, stalledDays: 2,
  },
  ...patch,
} as WorkNode)

describe("SignalRow", () => {
  it("五类节点使用类型图标，优先级和标记色点可区分，状态只用一个 Badge", () => {
    for (const kind of ["idea", "proposal", "requirement", "task", "note"] as const) {
      const html = render(createElement(SignalRow, { node: node({ nodeKind: kind, attention: kind === "task" ? node().attention : null }) }))
      assert.match(html, /lucide/)
      assert.ok(html.includes(kind))
    }
    const html = render(createElement(SignalRow, {
      node: node(),
      project: { id: "p1", name: "每周食谱", icon: "🍳", color: "amber", kind: "workstream" } as Project,
    }))
    assert.match(html, /🍳/)
    assert.match(html, /P0/)
    assert.match(html, /data-card-color="info"/)
    assert.match(html, /需要我/)
    assert.doesNotMatch(html, /T3 运行中/)
    assert.match(html, /aria-label="整理周五采购清单"|title="整理周五采购清单"/)
  })

  it("无项目使用缺省图标，LOD 隐藏徽标和操作但仍保留标题", () => {
    const unassigned = node({ projectId: null, projectName: null })
    const full = render(createElement(SignalRow, { node: unassigned }))
    assert.match(full, /lucide-circle-dashed|CircleDashed|circle-dashed/)
    const html = render(createElement(SignalRow, {
      node: unassigned,
      lod: true,
      actions: createElement("button", { type: "button" }, "操作"),
    }))
    assert.doesNotMatch(html, /circle-dashed|需要我|P0/)
    assert.match(html, /整理周五采购清单/)
    assert.doesNotMatch(html, /data-card-color/)
    assert.match(html, /invisible/)
  })
})
