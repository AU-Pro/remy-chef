import { Layers, Lightbulb } from "lucide-react"
import type { Board } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Dot } from "@/components/common"

type Lineage = Board["lineage"][string]

/** Upstream of a Task: its requirement (focusable) or, for quick Tasks, the topic it came from. */
export function LineageChip({
  lineage,
  onFocus,
  onHover,
}: {
  lineage?: Lineage
  onFocus?: (requirementId: string) => void
  onHover?: (requirementId: string | null) => void
}) {
  const r = lineage?.requirement
  const origin = lineage?.origin
  if (r)
    return (
      <Button
        type="button"
        size="xs"
        variant="ghost"
        title={"按需求聚焦 · " + r.title}
        className="relative z-10 -ml-2 max-w-[calc(100%+0.5rem)] min-w-0 justify-start text-muted-foreground"
        onClick={() => onFocus?.(r.id)}
        onPointerEnter={() => onHover?.(r.id)}
        onPointerLeave={() => onHover?.(null)}
        onFocus={() => onHover?.(r.id)}
        onBlur={() => onHover?.(null)}
      >
        <Layers />
        <span className="shrink-0">所属需求</span>
        <Dot />
        <span className="truncate text-foreground">
          {r.title}
          {r.archived && "（已归档）"}
        </span>
      </Button>
    )
  if (!origin) return null
  return (
    <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground [&>svg]:size-3 [&>svg]:shrink-0">
      <Lightbulb />
      <span className="shrink-0">来源议题</span>
      <Dot />
      <span className="truncate text-foreground">{origin.title}</span>
    </span>
  )
}
