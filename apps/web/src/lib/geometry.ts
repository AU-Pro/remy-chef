import { CARD_HEIGHT, CARD_WIDTH, type Frame, type WorkNode } from "@remy/shared"
export const CARD = { width: CARD_WIDTH, height: CARD_HEIGHT } as const
export type Point = { x: number; y: number }
export function hitFrame(frames: Frame[], center: Point) {
  return (
    [...frames]
      .sort((a, b) => b.zIndex - a.zIndex)
      .find(
        (f) =>
          center.x >= f.x &&
          center.x <= f.x + f.width &&
          center.y >= f.y &&
          center.y <= f.y + f.height,
      )?.id ?? null
  )
}
export function movedMembers(
  members: WorkNode[],
  frames: Map<string, Point>,
  moved: Map<string, Point>,
) {
  const positions = new Map(moved)
  for (const n of members) {
    const delta = n.canvasFrameId && frames.get(n.canvasFrameId)
    if (delta) positions.set(n.id, { x: n.x + delta.x, y: n.y + delta.y })
  }
  return positions
}
