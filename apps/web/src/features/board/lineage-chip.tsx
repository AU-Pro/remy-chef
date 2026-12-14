import { kindIcons } from "@/components/node-meta"
import { ChevronRight } from "lucide-react"
import { kindNames, type Board } from "@remy/shared"
import { Button } from "@/components/ui/button"

type Lineage = Board["lineage"][string]

/** Keep the source next to the requirement, including on the moving card. */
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
  if (!r && !origin) return null
  const Icon = origin && kindIcons[origin.nodeKind]
  return (
    <div className="flex min-w-0 items-center gap-0.5 text-xs text-muted-foreground">
      {origin && Icon && (
        <span className="relative flex min-w-0 items-center gap-1"
          title={kindNames[origin.nodeKind] + " · " + origin.title + (lineage.sourceCount > 1 ? ` 等 ${lineage.sourceCount} 项` : "")}>
          <Icon />
          <span className="sr-only">来源{kindNames[origin.nodeKind]}</span>
          <span className="truncate">{origin.title}</span>
          {lineage.sourceCount > 1 && <span className="sr-only">等 {lineage.sourceCount} 项</span>}
        </span>
      )}
      {origin && r && <ChevronRight className="size-3 shrink-0" aria-hidden />}
      {r && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          title={"按需求聚焦 · " + r.title}
          className="relative z-10 min-w-0 shrink justify-start text-muted-foreground"
          onClick={() => onFocus?.(r.id)}
          onPointerEnter={() => onHover?.(r.id)}
          onPointerLeave={() => onHover?.(null)}
          onFocus={() => onHover?.(r.id)}
          onBlur={() => onHover?.(null)}
        >
          <kindIcons.requirement />
          <span className="sr-only">所属需求</span>
          <span className="truncate">
            {r.title}
            {r.archived && "（已归档）"}
          </span>
        </Button>
      )}
    </div>
  )
}
