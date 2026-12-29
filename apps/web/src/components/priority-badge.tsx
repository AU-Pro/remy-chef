import type { Priority } from "@remy/shared"
import { Badge } from "@/components/reui/badge"

const variant = {
  S: "invert",
  P0: "destructive-light",
  P1: "warning-light",
  P2: "info-light",
  P3: "outline",
} as const

export function PriorityBadge({
  priority,
  pendingLabel = false,
}: {
  priority: Priority | null
  pendingLabel?: boolean
}) {
  if (!priority) {
    return pendingLabel ? <span className="text-xs text-muted-foreground">待定</span> : null
  }
  return (
    <Badge
      radius="full"
      variant={variant[priority]}
      className={priority === "P2" ? "dark:[--info:var(--board-tone-primary-title)]" : undefined}
      aria-label={"优先级 " + priority}
    >
      {priority}
    </Badge>
  )
}
