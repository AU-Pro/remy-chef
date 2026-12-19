import { getBezierPath, Position, ViewportPortal } from "@xyflow/react"
import { CARD_WIDTH, mergePosition, type WorkNode } from "@remy/shared"
import { Frame, FramePanel, FrameTitle } from "@/components/reui/frame"
import { CARD } from "@/lib/geometry"
import type { TileNode } from "./flow-node-card"

export function canMerge(nodes: WorkNode[]) {
  return nodes.length >= 2 && nodes.every((node) =>
    node.status === "open" && (node.nodeKind === "proposal" || node.nodeKind === "idea")
    && node.projectId === nodes[0].projectId,
  )
}

// A viewport decoration cannot be dragged, connected or included in layout writes.
export function MergePreview({ sources, nodes }: { sources: TileNode[]; nodes: TileNode[] }) {
  const { x, y } = mergePosition(sources.map((item) => item.position), nodes.map((item) => item.position))
  return (
    <ViewportPortal>
      <div className="pointer-events-none absolute" role="img" aria-label="合并连线预览"
        style={{ left: x, top: y, width: CARD_WIDTH, zIndex: sources[0].zIndex }}>
        <svg aria-hidden className="absolute overflow-visible" width={1} height={1}>
          {sources.map((item) => {
            const [path] = getBezierPath({
              sourceX: item.position.x + CARD_WIDTH - x,
              sourceY: item.position.y + (item.measured?.height ?? CARD.height) / 2 - y,
              targetX: 0, targetY: CARD.height / 2,
              sourcePosition: Position.Right, targetPosition: Position.Left,
            })
            return <path key={item.id} d={path} fill="none" stroke="var(--brand)" strokeWidth={2} strokeDasharray="6 4" />
          })}
        </svg>
        <Frame spacing="sm" className="border-dashed border-primary">
          <FramePanel className="flex flex-col gap-1">
            <FrameTitle>新需求预览</FrameTitle>
            <p className="text-xs text-muted-foreground">确认合并后将保留这 {sources.length} 条来源。</p>
          </FramePanel>
        </Frame>
      </div>
    </ViewportPortal>
  )
}
