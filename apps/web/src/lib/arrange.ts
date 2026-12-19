import { CARD_ROW_HEIGHT, type Canvas, type Edge, type Frame, type LayoutPatch, type WorkNode } from "@remy/shared"
import { CARD } from "./geometry"

type Group = { frame: Frame | null; nodes: WorkNode[]; edges: Edge[] }
const origin = 80
const outerStep = CARD.width + 120
const innerGap = 52
const innerStep = CARD.width + innerGap
const padding = 24
const groupGap = 32

type Dated = Pick<WorkNode, "createdAt" | "id">
const byTime = (a: Dated, b: Dated) =>
  a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
const column = (n: WorkNode) => (n.nodeKind === "task" ? 2 : n.nodeKind === "requirement" ? 1 : 0)
const topic = (n: WorkNode) => n.nodeKind === "idea" || n.nodeKind === "proposal"

function relationshipBands({ nodes, edges }: Group) {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const requirements = nodes.filter((n) => n.nodeKind === "requirement")
  const merges = new Map<string, string[]>()
  const splits = new Map<string, string[]>()
  const parents = new Map<string, string[]>()
  const references = new Map<string, string[]>()
  function add(map: Map<string, string[]>, key: string, id: string) {
    const list = map.get(key) ?? []
    list.push(id)
    map.set(key, list)
  }
  for (const edge of edges) {
    const a = byId.get(edge.sourceNodeId),
      b = byId.get(edge.targetNodeId)
    if (!a || !b || a.projectId !== b.projectId) continue
    if (edge.relation === "merge" && topic(a) && b.nodeKind === "requirement") add(merges, b.id, a.id)
    if (edge.relation === "derive" && b.nodeKind === "task") add(parents, b.id, a.id)
    if (edge.relation === "split" && topic(a) && topic(b)) {
      add(splits, a.id, b.id)
      add(splits, b.id, a.id)
    }
    if (edge.relation === "reference") {
      if (a.nodeKind === "requirement") add(references, b.id, a.id)
      if (b.nodeKind === "requirement") add(references, a.id, b.id)
    }
  }
  // A multi-source breadth-first search visits direct merges first. Ties follow requirement order.
  const owner = new Map<string, string>()
  const queue: string[] = []
  for (const r of requirements) {
    owner.set(r.id, r.id)
    for (const id of merges.get(r.id) ?? []) {
      if (owner.has(id)) continue
      owner.set(id, r.id)
      queue.push(id)
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    for (const next of splits.get(id) ?? []) {
      if (owner.has(next)) continue
      owner.set(next, owner.get(id)!)
      queue.push(next)
    }
  }
  const earliest = (ids: string[]) => ids.map((id) => byId.get(id)!).sort(byTime)[0]?.id
  const secondary = new Set<string>()
  for (const n of nodes.filter((n) => n.nodeKind === "task")) {
    const sources = parents.get(n.id) ?? []
    const direct = earliest(sources.filter((id) => byId.get(id)?.nodeKind === "requirement"))
    const inherited = earliest(sources.flatMap((id) => owner.get(id) ?? []))
    const band = direct ?? inherited ?? earliest(references.get(n.id) ?? [])
    if (band) owner.set(n.id, band)
    else {
      const source = earliest(sources.filter((id) => topic(byId.get(id)!) && !references.has(id)))
      if (source) {
        // A weak reference belongs only to its endpoint.
        secondary.add(source)
        owner.set(n.id, source)
      }
    }
  }
  for (const n of nodes) {
    if (!owner.has(n.id)) {
      const ref = earliest(references.get(n.id) ?? [])
      if (ref) owner.set(n.id, ref)
      else if (secondary.has(n.id)) owner.set(n.id, n.id)
    }
  }
  const bands = new Map<string | undefined, WorkNode[]>()
  for (const n of nodes) {
    const band = owner.get(n.id)
    const members = bands.get(band) ?? []
    members.push(n)
    bands.set(band, members)
  }
  const ordered: WorkNode[][] = []
  for (const band of [
    ...requirements.map((r) => r.id),
    ...nodes.filter((n) => secondary.has(n.id)).map((n) => n.id),
    undefined,
  ]) {
    const members = bands.get(band)
    if (members) ordered.push(members)
  }
  return ordered
}

export function arrangeCanvas(canvas: Canvas, heights: ReadonlyMap<string, number>): LayoutPatch {
  const outside: Group = { frame: null, nodes: [], edges: [] }
  const byFrame = new Map<string, Group>()
  for (const frame of [...canvas.frames].sort(byTime)) {
    byFrame.set(frame.id, { frame, nodes: [], edges: [] })
  }
  const byNode = new Map<string, Group>()
  for (const node of [...canvas.nodes].sort(byTime)) {
    const group = node.canvasFrameId ? byFrame.get(node.canvasFrameId) ?? outside : outside
    group.nodes.push(node)
    byNode.set(node.id, group)
  }
  for (const edge of canvas.edges) {
    const group = byNode.get(edge.sourceNodeId)
    if (group && group === byNode.get(edge.targetNodeId)) group.edges.push(edge)
  }

  const patch: LayoutPatch = { space: canvas.space, nodes: [], frames: [] }
  function place(group: Group, x: number, y: number) {
    const { frame, nodes, edges } = group
    const step = frame ? innerStep : outerStep
    const columns = frame ? [...new Set(nodes.map(column))].sort() : [0, 1, 2]
    // Without links, use the available width instead of stacking same-kind cards.
    const gridColumns = frame && !edges.length
      ? Math.max(1, Math.min(3, Math.floor((frame.width - 2 * padding + innerGap) / innerStep)))
      : 0
    const bands = gridColumns ? [nodes] : relationshipBands(group)
    let width = frame?.width ?? 0
    let height = frame?.height ?? 0
    let top = frame ? 56 : 0
    for (const members of bands) {
      const nextY = [top, top, top]
      for (const [index, node] of members.entries()) {
        const col = gridColumns ? index % gridColumns : columns.indexOf(column(node))
        const left = (frame ? padding : 0) + col * step
        patch.nodes.push({
          id: node.id,
          x: x + left,
          y: y + nextY[col],
          frameId: frame?.id ?? null,
          expectedLayoutRevision: node.layoutRevision,
        })
        const measured = heights.get(node.id) ?? 0
        const cardHeight = Number.isFinite(measured) && measured > 0 ? measured : CARD.height
        nextY[col] += cardHeight + (CARD_ROW_HEIGHT - CARD.height)
        width = Math.max(width, left + CARD.width + padding)
        height = Math.max(height, nextY[col])
      }
      top = Math.max(...nextY) - padding + 56
    }
    if (frame) {
      patch.frames.push({ id: frame.id, x, y, width, height, expectedLayoutRevision: frame.layoutRevision })
    }
    return { width, height }
  }

  const core: Group[] = []
  const evolution: Group[] = []
  const empty: Group[] = []
  for (const group of byFrame.values()) {
    if (!group.nodes.length) empty.push(group)
    else if (group.edges.some((e) => e.relation !== "reference" && !e.isVisualOnly))
      evolution.push(group)
    else core.push(group)
  }

  function row(groups: Group[], x: number, y: number) {
    let height = 0
    for (const group of groups) {
      const size = place(group, x, y)
      height = Math.max(height, size.height)
      x += size.width + groupGap
    }
    return y + height + groupGap
  }

  if (!core.length && !evolution.length) {
    place(outside, origin, origin)
    let y = origin
    for (const group of empty) y = row([group], origin + 3 * outerStep, y)
    return patch
  }

  let x = origin
  let y = origin
  if (core.length) {
    // Keep ordinary frames together. One evolution group flanks them on the left.
    const left = evolution.shift()
    if (left) {
      const size = place(left, origin, origin)
      x += size.width + groupGap
      y += size.height + groupGap
    }
    y = Math.max(y, row(core, x, origin))
  }
  const remaining = [...evolution, ...empty]
  for (let i = 0; i < remaining.length; i += 2)
    y = row(remaining.slice(i, i + 2), x, y)
  if (outside.nodes.length) place(outside, origin, y)
  return patch
}
