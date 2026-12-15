import { kindIcons } from "@/components/node-meta"
import { kindNames, type Board } from "@remy/shared"
import { Button } from "@/components/ui/button"

type Lineage = Board["lineage"][string]

export function LineageChip({
  lineage,
  onFocus,
  onHover,
  disabled,
}: {
  lineage?: Lineage
  onFocus?: (requirementId: string) => void
  onHover?: (requirementId: string | null) => void
  disabled: boolean
}) {
  const r = lineage?.requirement
  const origin = lineage?.origin
  if (!r && !origin) return null
  const Icon = origin && kindIcons[origin.nodeKind]
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
      {origin && Icon && (
        <span className="flex min-w-0 items-center gap-1 px-2"
          title={kindNames[origin.nodeKind] + " · " + origin.title + (lineage.sourceCount > 1 ? ` 等 ${lineage.sourceCount} 项` : "")}>
          <Icon />
          <span className="sr-only">来源{kindNames[origin.nodeKind]}</span>
          <span className="truncate">{origin.title}</span>
          {lineage.sourceCount > 1 && <span className="sr-only">等 {lineage.sourceCount} 项</span>}
        </span>
      )}
      {r && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={disabled}
          title={"按需求聚焦 · " + r.title}
          className="relative z-10 min-w-0 justify-start text-muted-foreground"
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
