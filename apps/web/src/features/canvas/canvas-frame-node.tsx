import { NodeResizer, type Node, type NodeProps } from "@xyflow/react"
import { Frame as FrameIcon, GripVertical } from "lucide-react"
import { cn } from "cn"
import type { Frame as FrameData } from "@remy/shared"
import { Frame, FrameHeader, FrameTitle } from "@/components/reui/frame"
import { Badge } from "@/components/reui/badge"

export type FrameGeometry = { x: number; y: number; width: number; height: number }
export type FrameNode = Node<
  {
    frame: FrameData
    members: number
    resizeStart: () => void
    resize: (f: FrameData, g: FrameGeometry) => void
  },
  "frame"
>

export function CanvasFrameNode({ data, selected }: NodeProps<FrameNode>) {
  const f = data.frame
  return (
    <>
      <NodeResizer
        isVisible={selected}
        minWidth={160}
        minHeight={96}
        onResizeStart={data.resizeStart}
        onResizeEnd={(_, g) => data.resize(f, g)}
      />
      <Frame
        variant={f.styleVariant}
        spacing="sm"
        data-selected={selected || undefined}
        className={cn(
          "pointer-events-none size-full data-selected:border-brand/60",
          f.styleVariant === "ghost" && "border border-dashed border-border",
        )}
      >
        <FrameHeader className="frame-handle w-fit max-w-full cursor-grab flex-row items-center gap-1.5 active:cursor-grabbing">
          <GripVertical
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <FrameIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <FrameTitle className="truncate">{f.title}</FrameTitle>
          <Badge variant="outline" className="tabular-nums">
            {data.members}
          </Badge>
        </FrameHeader>
      </Frame>
    </>
  )
}
