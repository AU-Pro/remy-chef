import { useEffect, useState, type ReactNode } from "react"
import { useReactFlow } from "@xyflow/react"
import { LayoutGrid, Maximize, Minus, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Badge } from "@/components/reui/badge"
import { Frame } from "@/components/reui/frame"

function Control({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  )
}

export function CanvasControls({ fit, arrange }: { fit: () => Promise<void>; arrange: () => void }) {
  const flow = useReactFlow()
  const [zoom, setZoom] = useState<number | null>(null)
  useEffect(() => {
    if (zoom === null) return
    const timer = window.setTimeout(() => setZoom(null), 1200)
    return () => window.clearTimeout(timer)
  }, [zoom])
  async function reportZoom(change: Promise<unknown>) {
    await change
    setZoom(Math.round(flow.getZoom() * 100))
  }
  return (
    <Frame spacing="xs" className="pointer-events-auto items-center bg-float" role="group" aria-label="画布视图操作">
      <output aria-label="画布缩放比例" className="pointer-events-none absolute bottom-full mb-2 tabular-nums">
        {zoom !== null && <Badge variant="secondary">{zoom}%</Badge>}
      </output>
      <Control label="放大" onClick={() => void reportZoom(flow.zoomIn())}>
        <Plus />
      </Control>
      <Control label="缩小" onClick={() => void reportZoom(flow.zoomOut())}>
        <Minus />
      </Control>
      <Control label="适配画布" onClick={() => void reportZoom(fit())}>
        <Maximize />
      </Control>
      <Control label="一键整理" onClick={arrange}><LayoutGrid /></Control>
    </Frame>
  )
}
