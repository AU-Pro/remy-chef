import { useLayoutEffect, useMemo, useState } from "react"
import { useStore } from "@xyflow/react"
import { PANEL, useWorkbench, type NodeLink } from "@/app/workbench-state"
import { Popover, PopoverContent } from "@/components/ui/popover"
import { DetailCore, InspectorResize } from "@/features/inspector/inspector-shell"

const defaultSize = { width: 520, height: 620 }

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
  const [size, setSize] = useState(defaultSize)
  const paneHeight = useStore((s) => s.height)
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
  const padding = {
    top: wb.headerHeight,
    bottom: selection ? 132 : 84,
    left: insets.left + PANEL.inspector.rail,
    right: insets.right + PANEL.inspector.rail,
  }
  const cardLeft = panX + (x ?? 0) * zoom
  const cardRight = cardLeft + (width ?? 0) * zoom
  // Choose the side independently of the drag so a growing popup never flips
  // across the card under the pointer.
  const leftRoom = cardLeft - padding.left - sideOffset
  const rightRoom = paneWidth - padding.right - cardRight - sideOffset
  const side = rightRoom >= defaultSize.width || rightRoom >= leftRoom ? "right" : "left"
  const room = side === "right" ? rightRoom : leftRoom
  const maxHeight = paneHeight - padding.top - padding.bottom
  // The header shrinks when a drawer opens. Use its full height for this
  // decision so changing surfaces cannot immediately reverse the decision.
  const crowded = !!anchor && Math.min(room, paneHeight - 120 - padding.bottom) < PANEL.inspector.minSize
  const panelWidth = Math.min(size.width, room)
  const panelHeight = Math.min(size.height, maxHeight)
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
        side={side}
        sideOffset={sideOffset}
        collisionBoundary={pane!}
        collisionPadding={padding}
        collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "none" }}
        positionerClassName="canvas-inspector-position"
        className="inspector-frame canvas-inspector motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none"
        style={{ width: panelWidth, height: panelHeight }}
        finalFocus={false}
      >
        <DetailCore
          popover
          id={target.id}
          task={target.nodeKind === "task"}
          close={() => wb.closeInspector(target.id)}
          open={wb.openInspector}
        />
        <InspectorResize width={panelWidth} height={panelHeight} maxWidth={room} maxHeight={maxHeight}
          resize={(width, height) => setSize({ width, height })} />
      </PopoverContent>
    </Popover>
  )
}
