import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { LayoutPatch, type Canvas, type Edge, type Frame, type WorkNode } from "../packages/shared/src"
import { arrangeCanvas } from "../apps/web/src/lib/arrange"

const node = (id: string, nodeKind: WorkNode["nodeKind"], canvasFrameId: string | null = null) =>
  ({ id, nodeKind, canvasFrameId, createdAt: id, projectId: null, layoutRevision: 3 }) as WorkNode
const frame = (id: string, width: number, height: number) =>
  ({ id, width, height, createdAt: "same", projectId: null, layoutRevision: 4 }) as Frame
const edge = (relation: Edge["relation"], sourceNodeId: string, targetNodeId: string) =>
  ({ relation, sourceNodeId, targetNodeId }) as Edge
const canvas = (nodes: WorkNode[], edges: Edge[] = [], frames: Frame[] = []): Canvas => ({
  space: "none",
  nodes,
  edges,
  frames,
  progress: {},
})
describe("一键整理", () => {
  it("三列按需求归属分带，拆分环、等距冲突、直接归属和跨空间边均稳定", () => {
    const input = canvas(
      [
        node("r1", "requirement"),
        node("r2", "requirement"),
        node("a", "idea"),
        node("b", "proposal"),
        node("c", "proposal"),
        node("d", "task"),
        node("t", "task"),
        node("n", "note"),
      ],
      [
        edge("merge", "a", "r1"),
        edge("split", "a", "b"),
        edge("split", "b", "c"),
        edge("split", "c", "a"),
        edge("merge", "c", "r2"),
        edge("derive", "b", "d"),
        edge("derive", "r2", "t"),
        edge("derive", "a", "t"),
        edge("reference", "n", "r2"),
        edge("merge", "b", "outside"),
      ],
    )
    const layout = arrangeCanvas(
      input,
      new Map([
        ["a", 200],
        ["b", NaN],
      ]),
    )
    const positions = Object.fromEntries(layout.nodes.map((n) => [n.id, [n.x, n.y]]))
    assert.deepEqual(positions, {
      a: [80, 80],
      b: [80, 304],
      r1: [508, 80],
      d: [936, 80],
      c: [80, 480],
      n: [80, 624],
      r2: [508, 480],
      t: [936, 480],
    })
    assert.ok(layout.nodes.every((n) => n.expectedLayoutRevision === 3 && n.frameId === null))
    assert.deepEqual(
      arrangeCanvas(
        { ...input, nodes: input.nodes.reverse(), edges: input.edges.reverse() },
        new Map([["a", 200]]),
      ),
      layout,
    )
  })
  it("未归属来源及任务单独成带；孤立节点结尾排放，已有框在右侧保留尺寸", () => {
    const frames = ["z", "a"].map(
      (id) => ({ id, createdAt: id, width: 430, height: 180, layoutRevision: 4 }) as Frame,
    )
    const input = canvas(
      [node("a", "task"), node("b", "idea"), node("c", "task"), node("d", "note")],
      [edge("derive", "b", "c")],
      frames,
    )
    for (const h of [0, -1, Infinity, NaN]) {
      const p = arrangeCanvas(input, new Map([["b", h]]))
      assert.deepEqual(
        p.nodes.map((n) => [n.id, n.x, n.y]),
        [
          ["b", 80, 80],
          ["c", 936, 80],
          ["a", 936, 256],
          ["d", 80, 256],
        ],
      )
      assert.deepEqual(
        p.frames.map((f) => [f.id, f.x, f.y, f.width, f.height, f.expectedLayoutRevision]),
        [
          ["a", 1364, 80, 430, 180, 4],
          ["z", 1364, 292, 430, 180, 4],
        ],
      )
    }
    assert.deepEqual(arrangeCanvas(canvas([]), new Map()), { space: "none", nodes: [], frames: [] })
  })

  it("三组卡片留在原框，关联卡片按列对齐，无连线的三张卡横排且原框无需扩大", () => {
    const input = canvas(
      [
        node("a1", "idea", "A"), node("a2", "proposal", "A"),
        node("a3", "requirement", "A"), node("a4", "task", "A"),
        node("b1", "idea", "B"), node("b2", "proposal", "B"),
        node("b3", "requirement", "B"), node("b4", "task", "B"), node("b5", "task", "B"),
        node("c1", "task", "C"), node("c2", "task", "C"), node("c3", "task", "C"),
      ],
      [
        edge("merge", "a1", "a3"), edge("merge", "a2", "a3"), edge("derive", "a3", "a4"),
        edge("split", "b1", "b2"), edge("merge", "b2", "b3"),
        edge("derive", "b3", "b4"), edge("derive", "b3", "b5"),
      ],
      [frame("C", 1076, 300), frame("A", 1076, 524), frame("B", 1076, 524)],
    )
    const heights = new Map(input.nodes.map((n) => [n.id, 200]))
    const patch = LayoutPatch.parse(arrangeCanvas(input, heights))
    assert.equal(patch.space, input.space)
    assert.deepEqual(patch.frames.map((f) => [f.id, f.width, f.height, f.expectedLayoutRevision]), [
      ["A", 1076, 524, 4], ["B", 1076, 524, 4], ["C", 1076, 300, 4],
    ])
    const [a, b, c] = patch.frames
    assert.equal(a.y, b.y)
    assert.ok(b.x >= a.x + a.width + 32)
    assert.ok(c.y >= a.y + a.height + 32)
    const frames = new Map(patch.frames.map((f) => [f.id, f]))
    const relative = Object.fromEntries(patch.nodes.map((n) => {
      const f = frames.get(n.frameId!)!
      assert.equal(n.expectedLayoutRevision, 3)
      return [n.id, [n.frameId, n.x - f.x, n.y - f.y]]
    }))
    assert.deepEqual(relative, {
      a1: ["A", 24, 56], a2: ["A", 24, 280], a3: ["A", 384, 56], a4: ["A", 744, 56],
      b1: ["B", 24, 56], b2: ["B", 24, 280], b3: ["B", 384, 56], b4: ["B", 744, 56], b5: ["B", 744, 280],
      c1: ["C", 24, 56], c2: ["C", 384, 56], c3: ["C", 744, 56],
    })
    const reversed = {
      ...input,
      nodes: [...input.nodes].reverse().map((n) => ({ ...n, x: 900, y: -400 })),
      frames: [...input.frames].reverse().map((f) => ({ ...f, x: -900, y: 100 })),
      edges: [...input.edges].reverse(),
    }
    assert.deepEqual(arrangeCanvas(reversed, heights), patch)
  })

  it("只按框内连线分带，跨框边和位置不改变归属，失效的框编号按框外处理", () => {
    const input = canvas(
      [
        node("a", "idea", "A"), node("b", "proposal", "A"),
        node("r", "requirement", "B"), node("t", "task", "B"),
        { ...node("i", "idea"), x: 180, y: 200 },
        node("r2", "requirement"), node("t2", "task", "deleted"),
      ],
      [edge("derive", "r", "t"), edge("merge", "i", "r2"), edge("derive", "r2", "t2")],
      [{ ...frame("A", 1076, 300), x: 80, y: 80 }, frame("B", 800, 300)],
    )
    const patch = arrangeCanvas(input, new Map())
    const cross = [
      edge("merge", "a", "r"), edge("split", "i", "b"), edge("derive", "r", "t2"),
      edge("reference", "b", "r2"), edge("reference", "missing", "a"),
    ]
    assert.deepEqual(arrangeCanvas({ ...input, edges: [...cross, ...input.edges] }, new Map()), patch)
    const outside = patch.nodes.filter((n) => n.frameId === null)
    assert.deepEqual(outside.map((n) => [n.id, n.x - outside[0].x, n.y - outside[0].y]), [
      ["i", 0, 0], ["r2", 428, 0], ["t2", 856, 0],
    ])
    assert.ok(patch.frames.every((f) => outside[0].y >= f.y + f.height + 32))
  })

  it("按高卡扩框，跳过空列和保留空框，下一行避开最高框，重复整理不再改变尺寸或位置", () => {
    const input = canvas(
      [
        node("r1", "requirement", "A"), node("t1", "task", "A"),
        node("r2", "requirement", "A"), node("t2", "task", "A"),
        node("n", "note", "C"),
      ],
      [edge("derive", "r1", "t1"), edge("derive", "r2", "t2")],
      [frame("A", 160, 96), frame("B", 420, 240), frame("C", 160, 96)],
    )
    const heights = new Map([["t1", 360], ["r2", 190], ["n", NaN]])
    const patch = arrangeCanvas(input, heights)
    const [a, empty, c] = patch.frames
    assert.deepEqual([a.width, a.height], [716, 56 + 360 + 56 + 190 + 24])
    assert.deepEqual([empty.width, empty.height], [420, 240])
    assert.ok(empty.x >= a.x + a.width + 32)
    assert.ok(c.y >= a.y + a.height + 32)
    assert.deepEqual([c.width, c.height], [356, 200])
    assert.deepEqual(patch.nodes.map((n) => [n.id, n.x, n.y]), [
      ["r1", a.x + 24, a.y + 56], ["t1", a.x + 384, a.y + 56],
      ["r2", a.x + 24, a.y + 472], ["t2", a.x + 384, a.y + 472],
      ["n", c.x + 24, c.y + 56],
    ])
    const saved = {
      ...input,
      frames: input.frames.map((f) => ({ ...f, ...patch.frames.find((p) => p.id === f.id)! })),
      nodes: input.nodes.map((n) => {
        const { x, y, frameId } = patch.nodes.find((p) => p.id === n.id)!
        return { ...n, x, y, canvasFrameId: frameId }
      }),
    }
    assert.deepEqual(arrangeCanvas(saved, heights), patch)
  })
})
