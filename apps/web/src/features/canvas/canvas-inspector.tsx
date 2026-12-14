import { useLayoutEffect, useMemo } from "react"
import { useStore } from "@xyflow/react"
import { useWorkbench, type NodeLink } from "@/app/workbench-state"
import { Popover, PopoverContent } from "@/components/ui/popover"
import { Frame, FramePanel } from "@/components/reui/frame"
import { DetailCore } from "@/features/inspector/inspector-shell"

export function CanvasInspector({
  target,
  insets,
  selection,
  paneWidth,
  onCrowded,
}: {
  target: NodeLink
  insets: { left: number; right: number }
  selection: boolean
  paneWidth: number
  onCrowded: (id: string | null) => void
}) {
  const wb = useWorkbench()
  const [panX, panY, zoom] = useStore((s) => s.transform)
  const node = useStore((s) => s.nodeLookup.get(target.id))
  const pane = useStore((s) => s.domNode)
  const x = node?.internals.positionAbsolute.x,
    y = node?.internals.positionAbsolute.y
  const width = node?.measured.width,
    height = node?.measured.height
  const anchor = useMemo(() => {
    if (x === undefined || y === undefined || !width || !height || !pane) return null
    return {
      contextElement: pane,
      getBoundingClientRect() {
        const bounds = pane.getBoundingClientRect()
        return new DOMRect(
          bounds.left + panX + x * zoom,
          bounds.top + panY + y * zoom,
          width * zoom,
          height * zoom,
        )
      },
    }
  }, [panX, panY, zoom, x, y, width, height, pane])
  const sideOffset = 12
  const padding = { left: insets.left + 40, right: insets.right + 40 }
  const cardLeft = panX + (x ?? 0) * zoom
  const cardRight = cardLeft + (width ?? 0) * zoom
  const room = Math.max(cardLeft - padding.left, paneWidth - padding.right - cardRight) - sideOffset
  const crowded = !!anchor && room < 360
  useLayoutEffect(() => {
    onCrowded(crowded ? target.id : null)
  }, [crowded, target.id, onCrowded])
  if (!anchor || crowded) return null
  return (
    <Popover
      open
      modal={false}
      onOpenChange={(_, details) => {
        if (
          details.reason === "outside-press" ||
          details.reason === "focus-out" ||
          details.reason === "escape-key"
        ) {
          details.cancel()
          if (details.reason === "escape-key") details.allowPropagation()
        }
      }}
    >
      <PopoverContent
        anchor={anchor}
        positionMethod="fixed"
        side="right"
        sideOffset={sideOffset}
        collisionBoundary={pane!}
        collisionPadding={{
          top: wb.headerHeight,
          bottom: selection ? 132 : 84,
          ...padding,
        }}
        collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "none" }}
        positionerClassName="canvas-inspector-position"
        render={<Frame spacing="sm" />}
        className="canvas-inspector motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none"
        style={{ width: Math.min(420, room) }}
        finalFocus={false}
      >
        <FramePanel className="flex min-h-0 flex-1 flex-col gap-3 overflow-visible">
          <DetailCore
            popover
            id={target.id}
            task={target.nodeKind === "task"}
            close={() => wb.closeInspector(target.id)}
            open={wb.openInspector}
          />
        </FramePanel>
      </PopoverContent>
    </Popover>
  )
}
