import { useEffect, useRef, type ReactNode, type CSSProperties } from "react"
import { GripVertical, LocateFixed, Palette } from "lucide-react"
import { stageNames, stages, type Board, type WorkNode } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { KanbanItemHandle } from "@/components/reui/kanban"
import type { Highlight } from "@/app/workbench-state"
import { StageBadge } from "@/components/node-meta"
import { FramePanel } from "@/components/reui/frame"
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover"
import { CardColorPicker } from "./card-color-picker"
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
  locate,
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
  locate?: (n: WorkNode) => void
  focusRequirement?: (id: string) => void
  hoverRequirement?: (id: string | null) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const lit = highlight?.id === n.id
  useEffect(() => {
    if (lit) ref.current?.scrollIntoView({ block: "nearest", inline: "center" })
  }, [lit, highlight?.seq])
  const scene = sceneSlot ?? (n.stage && <StageScene taskId={n.id} stage={n.stage} stageVersion={n.stageRevision} paused={preview || isDragging} laneColor={laneColor} />)
  const step = stages.indexOf(n.stage!) + 1
  return (
    <FramePanel
      fit
      ref={ref}
      inert={preview}
      aria-hidden={preview || undefined}
      data-completed={n.stage === "completed" || undefined}
      data-dimmed={dimmed || undefined}
      style={
        {
          "--lane-title": `var(--board-tone-${laneColor ?? "muted"}-title)`,
          ...(n.cardColor
            ? {
                "--task-accent": `var(--board-tone-${n.cardColor}-title)`,
                "--task-bg": `var(--board-tone-${n.cardColor}-card)`,
                "--task-border": `var(--board-tone-${n.cardColor}-${n.cardColor === (laneColor ?? "muted") ? "border-strong" : "border"})`,
              }
            : {}),
        } as CSSProperties
      }
      data-scene={!!scene || undefined}
      className="task-card group/task flex flex-col gap-1.5"
    >
      {lit && (
        <span
          key={highlight.seq}
          aria-hidden
          className="remy-highlight pointer-events-none absolute inset-0 z-20 rounded-[inherit] ring-2 ring-brand ring-inset"
        />
      )}
      <div className="flex min-h-7 items-center gap-1">
        <span className="min-w-0 truncate text-xs text-muted-foreground" title={n.projectName ?? "无项目"}>
          {n.projectName ?? "无项目"}
        </span>
        {!preview && (
          <>
            {/* Collapse only the secondary actions. The project can grow without moving Edit or T3. */}
            <span className="relative z-10 ml-auto flex max-w-0 shrink-0 justify-end gap-1 opacity-0
              group-hover/task:max-w-none group-hover/task:opacity-100
              group-focus-within/task:max-w-none group-focus-within/task:opacity-100
              has-aria-expanded:max-w-none has-aria-expanded:opacity-100
              [@media(hover:none),(any-pointer:coarse)]:max-w-none [@media(hover:none),(any-pointer:coarse)]:opacity-100">
              <Popover>
                <PopoverTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={"设置卡片背景色 · " + n.title}
                    />
                  }
                >
                  <Palette />
                </PopoverTrigger>
                <PopoverContent align="end" className="w-fit">
                  <CardColorPicker n={n} />
                </PopoverContent>
              </Popover>
              {locate && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label="回菜品设计台定位"
                        onClick={() => locate(n)}
                      />
                    }
                  >
                    <LocateFixed />
                  </TooltipTrigger>
                  <TooltipContent>回菜品设计台定位</TooltipContent>
                </Tooltip>
              )}
            </span>
            <CardActions node={n} edit={open} compact={mini} disabled={isDragging} />
            <KanbanItemHandle
              className="relative z-10 touch-none text-muted-foreground"
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={"拖动" + n.title}
                />
              }
            >
              <GripVertical />
            </KanbanItemHandle>
          </>
        )}
      </div>
      <TaskPreview task={n} open={open} disabled={preview || isDragging} />
      {!mini && <LineageChip lineage={lineage} onFocus={focusRequirement} onHover={hoverRequirement} />}
      <div className="pointer-events-none flex items-center gap-3">
        {scene && (
          <div className={mini ? "stage-slot size-13 shrink-0" : "stage-slot size-16 shrink-0"}>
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
    </FramePanel>
  )
}
