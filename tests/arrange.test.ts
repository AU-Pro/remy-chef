import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { CARD_WIDTH, CARD_HEIGHT, LayoutPatch, type Canvas, type Edge, type Frame, type WorkNode } from "../packages/shared/src"
import { arrangeCanvas } from "../apps/web/src/lib/arrange"

const node = (id: string, x: number, y: number, canvasFrameId: string | null = null) =>
  ({ id, x, y, canvasFrameId, layoutRevision: 3 }) as WorkNode
const frame = (id: string, x: number, y: number, width: number, height: number) =>
  ({ id, x, y, width, height, layoutRevision: 4 }) as Frame
const canvas = (nodes: WorkNode[], frames: Frame[] = [], edges: Edge[] = []): Canvas =>
  ({ space: "none", nodes, edges, frames, progress: {} })

type Box = { id: string; x: number; y: number; width: number; height: number }
function checkSpacing(items: Box[]) {
  for (const [index, a] of items.entries()) {
    for (const b of items.slice(index + 1)) {
      assert.ok(a.x + a.width + 20 <= b.x || b.x + b.width + 20 <= a.x ||
        a.y + a.height + 20 <= b.y || b.y + b.height + 20 <= a.y, JSON.stringify({ a, b }))
    }
  }
}

function arrange(input: Canvas, heights = new Map<string, number>()) {
  const snapshot = structuredClone(input)
  const patch = LayoutPatch.parse(arrangeCanvas(input, heights))
  assert.deepEqual(input, snapshot)
  assert.equal(patch.space, input.space)
  assert.equal(patch.nodes.length, input.nodes.length)
  assert.equal(patch.frames.length, input.frames.length)
  const boxes = patch.nodes.map((item) => {
    assert.equal(item.expectedLayoutRevision, 3)
    const measured = heights.get(item.id)
    const height = measured && Number.isFinite(measured) ? Math.max(CARD_HEIGHT, measured) : CARD_HEIGHT
    return { ...item, width: CARD_WIDTH, height }
  })
  for (const item of [...patch.frames, ...boxes]) {
    assert.ok(item.x % 20 === 0 && item.y % 20 === 0)
  }
  checkSpacing([...patch.frames, ...boxes.filter((box) => !box.frameId)])
  for (const f of patch.frames) {
    assert.equal(f.expectedLayoutRevision, 4)
    assert.equal(f.width % 20, 0)
    assert.equal(f.height % 20, 0)
    const members = boxes.filter((box) => box.frameId === f.id)
    checkSpacing(members)
    for (const card of members) {
      assert.ok(card.x >= f.x + 20 && card.y >= f.y + 60)
      assert.ok(card.x + card.width + 20 <= f.x + f.width)
      assert.ok(card.y + card.height + 20 <= f.y + f.height)
    }
  }
  const saved = canvas(
    patch.nodes.map((n) => node(n.id, n.x, n.y, n.frameId)),
    patch.frames.map((f) => frame(f.id, f.x, f.y, f.width, f.height)),
    input.edges,
  )
  assert.deepEqual(arrangeCanvas(saved, heights), patch)
  assert.deepEqual(arrangeCanvas(canvas([...input.nodes].reverse(), [...input.frames].reverse()), heights), patch)
  return patch
}

describe("按原位一键整理", () => {
  it("相碰的框按原始坐标选择更近的一侧，成员随框移动并保持对齐", () => {
    const patch = arrange(canvas([node("inside", 20, 69, "B")], [
      frame("A", 0, 0, 400, 200),
      frame("B", 0, 9, 400, 200),
    ]))
    assert.deepEqual(patch.frames.map(({ x, y }) => [x, y]), [[0, 0], [0, 220]])
    assert.deepEqual(patch.nodes.map(({ x, y }) => [x, y]), [[20, 280]])
  })

  it("按最近网格吸附，包括负坐标、尺寸和空框，连线和类型不影响位置", () => {
    const input = canvas([
      { ...node("t", -387, -34), nodeKind: "task" },
      { ...node("r", 1328, 46), nodeKind: "requirement" },
      node("a", 84, 117, "A"),
      node("zero", 1702, -7),
    ], [frame("A", 39, 23, 681, 497), frame("B", 751, 55, 423, 249)], [
      { sourceNodeId: "t", targetNodeId: "r", relation: "derive" } as Edge,
      { sourceNodeId: "a", targetNodeId: "t", relation: "reference" } as Edge,
    ])
    const patch = arrange(input)
    assert.deepEqual(patch.frames.map((f) => [f.x, f.y, f.width, f.height]),
      [[40, 20, 680, 500], [760, 60, 420, 240]])
    assert.deepEqual(patch.nodes.map((n) => [n.id, n.x, n.y, n.frameId]),
      [["a", 80, 120, "A"], ["r", 1320, 40, null], ["t", -380, -40, null], ["zero", 1700, 0, null]])
    assert.deepEqual(arrange(canvas([])), { space: "none", nodes: [], frames: [] })
  })

  it("先用框内空位，依据实测高度补足统一间隔，不因同坐标而无谓扩框", () => {
    const patch = arrange(canvas([
      node("a", 0, 0, "F"), node("b", 0, 0, "F"), node("c", 0, 0, "F"),
    ], [frame("F", 0, 0, 980, 260)]), new Map([["a", 165], ["b", 178], ["c", 159]]))
    assert.deepEqual(patch.nodes.map((n) => [n.x, n.y]), [[20, 60], [340, 60], [660, 60]])
    assert.deepEqual([patch.frames[0].width, patch.frames[0].height], [980, 260])
  })

  it("窄框按超高卡片扩展，先排成员再避让其他框与散卡，失效的框编号按框外处理", () => {
    const input = canvas([
      node("t", 11, 21, "A"), node("a", 15, 21, "B"), node("b", 15, 22, "B"),
      node("i", 200, 340, "deleted"), node("n", 0, 0), node("far", 1960, 20),
    ], [frame("A", 0, 0, 160, 96), frame("B", 1, 1, 340, 160), frame("empty", 3, 1, 405, 219)])
    const patch = arrange(input, new Map([["t", 4041.5], ["a", 90], ["b", 173]]))
    assert.deepEqual([patch.frames[0].width, patch.frames[0].height], [340, 4140])
    assert.deepEqual(patch.nodes.map((n) => [n.id, n.frameId]),
      [["a", "B"], ["b", "B"], ["far", null], ["i", null], ["n", null], ["t", "A"]])
    assert.equal(patch.nodes.find((n) => n.id === "far")!.x, 1960)
  })

  it("在网格上选择最近的无碰撞落点，未测量或无效高度使用标准尺寸", () => {
    for (const height of [0, NaN, Infinity, -1]) {
      const patch = arrange(canvas([node("a", 0, 0), node("b", 18, 35)]), new Map([["a", height]]))
      assert.deepEqual(patch.nodes.map((n) => [n.x, n.y]), [[0, 0], [20, 100]])
    }
  })

  it("同一位置的大量异高卡、相交的框、框头和跨框连线始终不重叠且稳定", () => {
    const nodes = Array.from({ length: 100 }, (_, i) =>
      node("n" + i, 21 + i % 7, 59 + i % 9, ["A", "B", null][i % 3]))
    const frames = [frame("A", 1, 3, 724, 360), frame("B", -19, 199, 970, 460)]
    const edges = nodes.slice(1).map((n, i) =>
      ({ sourceNodeId: nodes[i].id, targetNodeId: n.id, relation: "merge" }) as Edge)
    const patch = arrange(canvas(nodes, frames, edges), new Map(nodes.map((n, i) => [n.id, 80 + i % 8 * 23])))
    for (const item of nodes) assert.equal(patch.nodes.find((n) => n.id === item.id)?.frameId, item.canvasFrameId)
  })
})
