import type { Canvas, Frame, WorkNode } from "@remy/shared"

function byPosition(a: Pick<Frame, "id" | "x" | "y">, b: Pick<Frame, "id" | "x" | "y">) {
  return a.y - b.y || a.x - b.x || a.id.localeCompare(b.id)
}

export function groupCanvasLayers(data: Pick<Canvas, "frames" | "nodes">) {
  const groups = [...data.frames].sort(byPosition).map((frame) => ({ frame, members: [] as WorkNode[] }))
  const byFrame = new Map(groups.map((group) => [group.frame.id, group.members]))
  const unframed: WorkNode[] = []
  for (const node of [...data.nodes].sort(byPosition)) {
    const members = node.canvasFrameId ? byFrame.get(node.canvasFrameId) : undefined
    const group = members ?? unframed
    group.push(node)
  }
  return { groups, unframed }
}

export function readLayerExpansion(space: string): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem("remy.layers." + space) ?? "{}")
    if (!value || typeof value !== "object" || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([, expanded]) => typeof expanded === "boolean"))
  } catch {
    return {}
  }
}
