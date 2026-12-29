import type { KeyboardEvent, MouseEvent } from "react"
import type { WorkNode } from "@remy/shared"
import { useOptionalWorkbench } from "@/app/workbench-state"
import { applyBrush, exitBrush, usePaintState } from "@/app/use-card-paint"
import { cn } from "cn"

function stop(event: { stopPropagation: () => void }) {
  event.stopPropagation()
}

function historyShortcut(event: KeyboardEvent<HTMLButtonElement>) {
  const key = event.key.toLowerCase()
  return (event.metaKey || event.ctrlKey) && (key === "z" || key === "y")
}

export function CardPaintTarget({
  node,
  preview,
  dragging,
}: {
  node: Pick<WorkNode, "id" | "title" | "cardColor" | "cardWash">
  preview?: boolean
  dragging?: boolean
}) {
  const { brush, pendingTargetIds, singleShotPending } = usePaintState()
  const wb = useOptionalWorkbench()
  if (!brush || preview || dragging) return null
  const apply = (shift: boolean) => {
    if (pendingTargetIds.has(node.id)) return
    if (!shift && singleShotPending) return
    void applyBrush(node, wb?.historyScope, { shift })
  }
  return (
    <button
      type="button"
      data-paint-target={node.id}
      aria-label={"将配色应用到 " + node.title}
      className={cn(
        "nodrag nopan nokey absolute inset-0 z-30 rounded-[inherit] outline-none",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
      )}
      onPointerDown={stop}
      onPointerUp={stop}
      onMouseDown={stop}
      onMouseUp={stop}
      onTouchStart={stop}
      onTouchEnd={stop}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        stop(event)
        apply(event.shiftKey)
      }}
      onDoubleClick={stop}
      onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
        if (historyShortcut(event)) return
        event.stopPropagation()
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === "Escape") {
          event.preventDefault()
          exitBrush()
        } else if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          apply(event.shiftKey)
        }
      }}
    />
  )
}
