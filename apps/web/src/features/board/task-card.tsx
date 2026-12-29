import { useEffect, useRef, useState } from "react"
import { MoreHorizontal } from "lucide-react"
import { stageNames, type Board, type BoardTask, type Column, type WorkNode } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import type { Highlight } from "@/app/workbench-state"
import { FramePanel } from "@/components/reui/frame"
import { signalCardStyle, SignalRow } from "@/components/signal-row"
import { CardPaintTarget } from "@/components/card-paint-target"
import { useOptionalWorkbench } from "@/app/workbench-state"
import { usePaintState } from "@/app/use-card-paint"
import { LineageChip } from "./lineage-chip"
import { CardActions } from "@/features/inspector/card-actions"
import { TaskPreview } from "./task-preview"
import type { BoardDensity } from "./use-board-density"
import { cn } from "cn"

// KanbanItem omits tabindex so dnd-kit restores keyboard focus to this card's
// title after a drag. A tabindex of -1 would focus the wrapper instead.
export function TaskCard({
  n,
  column,
  density = "standard",
  dimmed,
  preview = false,
  mini = false,
  lineage,
  isDragging,
  highlight,
  open,
  focusRequirement,
  hoverRequirement,
}: {
  n: BoardTask
  column?: Column
  density?: BoardDensity
  dimmed?: boolean
  preview?: boolean
  mini?: boolean
  lineage?: Board["lineage"][string]
  isDragging: boolean
  highlight: Highlight | null
  open?: (n: WorkNode, trigger?: HTMLElement) => void
  focusRequirement?: (id: string) => void
  hoverRequirement?: (id: string | null) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const wb = useOptionalWorkbench()
  const painting = !!usePaintState().brush
  const project = n.projectId ? wb?.projectMap.get(n.projectId) : undefined
  const lit = highlight?.id === n.id
  useEffect(() => {
    if (lit) ref.current?.scrollIntoView({ block: "nearest", inline: "center" })
  }, [lit, highlight?.seq])
  useEffect(() => {
    if (painting) setMenuOpen(false)
  }, [painting])
  const disabled = preview || isDragging
  const compact = density === "compact" || mini
  const expanded = density === "expanded" && !mini
  const multi = (column?.boundStages.length ?? 0) > 1
  const stageIndex = column?.boundStages.indexOf(n.stage) ?? -1
  const meta = compact ? null : (
    <div className="flex min-w-0 items-center gap-1">
      {multi && stageIndex >= 0 && (
        <span title={stageNames[n.stage] + " · " + (stageIndex + 1) + "/" + column!.boundStages.length}>
          {stageIndex + 1}/{column!.boundStages.length}
        </span>
      )}
      {n.stage && (!column?.boundStages.length || !multi) && <span>{stageNames[n.stage]}</span>}
      {n.status === "open" && n.attention.stalledDays > 0 && <span className="tabular-nums">{n.attention.stalledDays} 天</span>}
      {expanded && n.t3Summary && <span className="truncate">{n.t3Summary}</span>}
      <div
        className={cn(
          "relative z-10 ml-auto shrink-0 transition-opacity duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:duration-100",
          "[@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:opacity-0",
          "group-hover/task:opacity-100 group-focus-within/task:opacity-100",
        )}
      >
        <CardActions node={n} edit={open} disabled={disabled} />
      </div>
    </div>
  )
  return (
    <FramePanel
      fit
      ref={ref}
      style={signalCardStyle(n, project)}
      inert={preview}
      aria-hidden={preview || undefined}
      data-dragging={(!preview && isDragging) || undefined}
      data-completed={n.stage === "completed" || undefined}
      data-dimmed={dimmed || undefined}
      data-stage={n.stage}
      data-signal-card=""
      data-card-wash={n.cardWash ?? undefined}
      className={cn(
        "task-card group/task relative isolate flex flex-col",
        compact ? "gap-0" : "gap-1",
        dimmed && "opacity-40",
      )}
    >
      {lit && (
        <span
          key={highlight.seq}
          aria-hidden
          className="remy-highlight pointer-events-none absolute inset-0 z-20 rounded-[inherit] ring-2 ring-brand ring-inset"
        />
      )}
      <SignalRow
        board
        node={n}
        titleSlot={<TaskPreview anchor={ref} task={n} open={open} disabled={disabled || painting} lineage={lineage} />}
        meta={meta}
        actions={compact && (
          <Popover open={menuOpen} onOpenChange={setMenuOpen}>
            <PopoverTrigger render={
              <Button ref={menuTrigger} type="button" size="icon-xs" variant="ghost" className="relative z-10"
                aria-label={"任务操作 · " + n.title} disabled={disabled} />
            }>
              <MoreHorizontal aria-hidden />
            </PopoverTrigger>
            <PopoverContent className="w-fit" align="end">
              <PopoverTitle className="sr-only">{n.title}</PopoverTitle>
              <CardActions node={n} disabled={disabled} edit={() => {
                setMenuOpen(false)
                open?.(n, menuTrigger.current ?? undefined)
              }} />
            </PopoverContent>
          </Popover>
        )}
      />
      <CardPaintTarget node={n} preview={preview} dragging={isDragging} />
      {expanded && (lineage?.requirement || lineage?.origin) && (
        <div className="lineage-chip">
          <LineageChip lineage={lineage} onFocus={focusRequirement} onHover={hoverRequirement} disabled={disabled} />
        </div>
      )}
    </FramePanel>
  )
}
