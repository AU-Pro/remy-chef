import type { ReactNode } from "react"
import { useReactFlow } from "@xyflow/react"
import { Maximize, Minus, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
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

export function CanvasControls() {
  const flow = useReactFlow()
  return (
    <Frame spacing="xs" className="pointer-events-auto items-center bg-float">
      <Control label="放大" onClick={() => void flow.zoomIn()}>
        <Plus />
      </Control>
      <Control label="缩小" onClick={() => void flow.zoomOut()}>
        <Minus />
      </Control>
      <Control
        label="适配画布"
        onClick={() => void flow.fitView({ padding: 0.2, maxZoom: 1.1 })}
      >
        <Maximize />
      </Control>
    </Frame>
  )
}
