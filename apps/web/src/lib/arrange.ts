import type { Canvas, LayoutPatch } from "@remy/shared"
import { CARD, type Point } from "./geometry"

const grid = 20
const gap = grid
const header = 60
// Use one representation of zero on both sides of the origin, including after JSON round trips.
const snap = (value: number) => Math.floor(value / grid + 0.5) * grid
const up = (value: number) => Math.ceil(value / grid) * grid
type Rect = Point & { width: number; height: number }
type Bounds = { left: number; top: number; right: number; bottom: number }
const outside: Bounds = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity }

// At the nearest free grid point each axis is either the preferred coordinate,
// a frame limit or an obstacle edge. Scan those columns, merging blocked y ranges
// in top-to-bottom order. Large cards don't require walking every grid square.
function nearest(rect: Rect, occupied: Rect[], bounds = outside) {
  const { left, top, right, bottom } = bounds
  const width = up(rect.width)
  const height = up(rect.height)
  const maxX = right - width
  const maxY = bottom - height
  const x0 = Math.max(left, Math.min(snap(rect.x), maxX))
  const y0 = Math.max(top, Math.min(snap(rect.y), maxY))
  const xs = new Set([x0])
  for (const item of occupied) {
    xs.add(item.x + up(item.width) + gap)
    xs.add(item.x - width - gap)
  }
  let best: Point | undefined
  let distance = Infinity
  function consider(x: number, y: number) {
    if (y < top || y > maxY) return
    const d = (x - rect.x) ** 2 + (y - rect.y) ** 2
    if (d < distance) {
      best = { x, y }
      distance = d
    }
  }
  for (const x of xs) {
    if (x < left || x > maxX || (x - rect.x) ** 2 >= distance) continue
    let start = top
    for (const item of occupied) {
      if (x >= item.x + item.width + gap || x + width + gap <= item.x) continue
      const end = item.y - height - gap
      if (end >= start) consider(x, Math.min(Math.max(start, y0), end))
      start = Math.max(start, item.y + up(item.height) + gap)
    }
    consider(x, Math.max(start, y0))
    if (best?.x === x0 && best.y === y0) break
  }
  return best
}

function byPosition(a: Point & { id: string }, b: Point & { id: string }) {
  return a.y - b.y || a.x - b.x || a.id.localeCompare(b.id)
}

export function arrangeCanvas(canvas: Canvas, heights: ReadonlyMap<string, number>): LayoutPatch {
  const frames = new Map(canvas.frames.map((frame) => [frame.id, {
    id: frame.id, x: snap(frame.x), y: snap(frame.y),
    width: Math.max(160, snap(frame.width)), height: Math.max(100, snap(frame.height)),
    expectedLayoutRevision: frame.layoutRevision,
  }]))
  const nodes = [...canvas.nodes].sort(byPosition).map((node) => {
    const measured = heights.get(node.id)
    return {
      id: node.id, x: node.x, y: node.y, width: CARD.width,
      height: measured && Number.isFinite(measured) ? Math.max(CARD.height, measured) : CARD.height,
      frameId: node.canvasFrameId && frames.has(node.canvasFrameId) ? node.canvasFrameId : null,
      expectedLayoutRevision: node.layoutRevision,
    }
  })

  for (const frame of frames.values()) {
    const members = nodes.filter((node) => node.frameId === frame.id)
    const placed: (Rect & { id: string })[] = []
    for (const node of members) {
      const bounds = {
        left: frame.x + gap, top: frame.y + header,
        right: frame.x + Math.max(frame.width - gap, gap + up(node.width)),
        bottom: frame.y + Math.max(frame.height - gap, header + up(node.height)),
      }
      // Use the original interior first. Only grow to the right or below when full.
      const point = nearest(node, placed, bounds) ?? nearest(node, placed, {
        ...bounds, right: Infinity, bottom: Infinity,
      })!
      Object.assign(node, point)
      frame.width = Math.max(frame.width, up(node.x - frame.x + node.width + gap))
      frame.height = Math.max(frame.height, up(node.y - frame.y + node.height + gap))
      placed.push(node)
      placed.sort(byPosition)
    }
  }

  const occupied: (Rect & { id: string })[] = []
  const loose = nodes.filter((node) => !node.frameId)
  for (const original of [...canvas.frames].sort(byPosition)) {
    const item = frames.get(original.id)!
    // Members are already on the grid. Compare moves from the unsnapped origin.
    const point = nearest({ ...item, x: original.x, y: original.y }, occupied)!
    for (const node of nodes) {
      if (node.frameId !== item.id) continue
      node.x += point.x - item.x
      node.y += point.y - item.y
    }
    Object.assign(item, point)
    occupied.push(item)
    occupied.sort(byPosition)
  }
  for (const node of loose) {
    Object.assign(node, nearest(node, occupied)!)
    occupied.push(node)
    occupied.sort(byPosition)
  }

  return {
    space: canvas.space,
    frames: [...frames.values()].sort((a, b) => a.id.localeCompare(b.id)),
    nodes: nodes.map(({ width, height, ...node }) => node).sort((a, b) => a.id.localeCompare(b.id)),
  }
}
