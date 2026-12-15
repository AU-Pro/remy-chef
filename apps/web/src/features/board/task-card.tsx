import { useEffect, useRef, type ReactNode } from "react"
import { GripVertical } from "lucide-react"
import { stageNames, stages, type Board, type WorkNode } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { KanbanItemHandle } from "@/components/reui/kanban"
import type { Highlight } from "@/app/workbench-state"
import { StageBadge } from "@/components/node-meta"
import { FramePanel } from "@/components/reui/frame"
import { taskStyle } from "./board-colors"
import { StageScene } from "./stage-scene"
import { LineageChip } from "./lineage-chip"
import { CardActions } from "@/features/inspector/card-actions"
import { TaskPreview } from "./task-preview"

export function TaskCard({
  n,
  laneColor,
  sceneSlot,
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
  n: WorkNode
  laneColor: WorkNode["cardColor"]
  sceneSlot?: ReactNode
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
  const lit = highlight?.id === n.id
  useEffect(() => {
    if (lit) ref.current?.scrollIntoView({ block: "nearest", inline: "center" })
  }, [lit, highlight?.seq])
  const disabled = preview || isDragging
  const scene = sceneSlot ?? (n.stage && (
    <StageScene taskId={n.id} stage={n.stage} stageVersion={n.stageRevision} paused={disabled} laneColor={laneColor} />
  ))
  const step = stages.indexOf(n.stage!) + 1
  return (
    <FramePanel
      fit
      ref={ref}
      inert={preview}
      aria-hidden={preview || undefined}
      data-completed={n.stage === "completed" || undefined}
      data-dimmed={dimmed || undefined}
      style={taskStyle(n.cardColor, laneColor)}
      data-scene={!!scene || undefined}
      className="task-card task-surface flex flex-col gap-1.5"
    >
      {lit && (
        <span
          key={highlight.seq}
          aria-hidden
          className="remy-highlight pointer-events-none absolute inset-0 z-20 rounded-[inherit] ring-2 ring-brand ring-inset"
        />
      )}
      <span className="task-stripe" aria-hidden />
      <div className="flex min-h-7 items-center justify-between gap-1">
        <span className="min-w-0 truncate text-xs text-muted-foreground" title={n.projectName ?? "无项目"}>
          {n.projectName ?? "无项目"}
        </span>
        {!preview && (
          <KanbanItemHandle
            className="relative z-10 touch-none text-muted-foreground"
            render={<Button type="button" size="icon-sm" variant="ghost" aria-label={"拖动" + n.title} />}
          >
            <GripVertical aria-hidden />
          </KanbanItemHandle>
        )}
      </div>
      <TaskPreview task={n} open={open} disabled={disabled} />
      {!mini && <LineageChip lineage={lineage} onFocus={focusRequirement} onHover={hoverRequirement} disabled={disabled} />}
      <div className="pointer-events-none flex items-center gap-3">
        {scene && (
          <div className="stage-slot size-13 shrink-0">
            {scene}
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums dark:[--primary:var(--board-tone-primary-title)]">
            <StageBadge stage={n.stage} />
            {n.roundNo !== null && n.roundNo > 1 && <span>第 {n.roundNo} 轮</span>}
            <span className="ml-auto">{step}/{stages.length}</span>
          </div>
          <Progress
            value={Math.round((step / stages.length) * 100)}
            aria-label={"任务进度 " + stageNames[n.stage!]}
            className="gap-0 [&_[data-slot=progress-indicator]]:bg-brand"
          />
        </div>
      </div>
      <CardActions node={n} edit={open} compact={mini} disabled={disabled} />
    </FramePanel>
  )
}
