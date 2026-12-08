import { useEffect, useRef, useState, type ReactNode, type CSSProperties } from "react"
import { GripVertical, LocateFixed, Palette } from "lucide-react"
import { stageNames, stages, type Board, type WorkNode } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Badge } from "@/components/reui/badge"
import { KanbanItemHandle } from "@/components/reui/kanban"
import { relativeTime } from "@/components/common"
import type { Highlight } from "@/app/workbench-state"
import { StageBadge } from "@/components/node-meta"
import { FramePanel } from "@/components/reui/frame"
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover"
import { CardColorPicker } from "./card-color-picker"
import { LineageChip } from "./lineage-chip"

export function TaskCard({
  n,
  laneColor,
  sceneSlot,
  dimmed,
  preview = false,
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
  lineage?: Board["lineage"][string]
  isDragging: boolean
  highlight: Highlight | null
  open?: (n: WorkNode) => void
  locate?: (n: WorkNode) => void
  focusRequirement?: (id: string) => void
  hoverRequirement?: (id: string | null) => void
}) {
  const [hover, setHover] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const lit = highlight?.id === n.id
  useEffect(() => {
    if (isDragging) setHover(false)
  }, [isDragging])
  useEffect(() => {
    if (lit) ref.current?.scrollIntoView({ block: "nearest", inline: "center" })
  }, [lit, highlight?.seq])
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
        n.cardColor
          ? ({
              "--task-bg": `var(--board-tone-${n.cardColor}-card)`,
              "--task-border": `var(--board-tone-${n.cardColor}-${n.cardColor === (laneColor ?? "muted") ? "border-strong" : "border"})`,
            } as CSSProperties)
          : undefined
      }
      data-scene={(sceneSlot != null && sceneSlot !== false) || undefined}
      className="task-card group/task flex flex-col gap-2"
    >
      {lit && (
        <span
          key={highlight.seq}
          aria-hidden
          className="remy-highlight pointer-events-none absolute inset-0 z-20 rounded-[inherit] ring-2 ring-brand ring-inset"
        />
      )}
      <div className="flex items-center gap-1">
        <Badge variant="outline" className="max-w-32 min-w-0">
          <span className="truncate">{n.projectName ?? "无项目"}</span>
        </Badge>
        {!preview && (
          <span className="ml-auto flex items-center gap-0.5">
            <Popover>
              <PopoverTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={"设置卡片背景色 · " + n.title}
                    className="relative z-10 opacity-0 transition-opacity group-hover/task:opacity-100 group-focus-within/task:opacity-100 aria-expanded:opacity-100 motion-reduce:transition-none"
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
                      className="relative z-10 opacity-0 transition-opacity group-hover/task:opacity-100 group-focus-within/task:opacity-100 focus-visible:opacity-100 motion-reduce:transition-none"
                      onClick={() => locate(n)}
                    />
                  }
                >
                  <LocateFixed />
                </TooltipTrigger>
                <TooltipContent>回菜品设计台定位</TooltipContent>
              </Tooltip>
            )}
            <KanbanItemHandle
              className="relative z-10"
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
          </span>
        )}
      </div>
      <HoverCard open={hover && !isDragging} onOpenChange={(v) => setHover(v && !isDragging)}>
        <HoverCardTrigger
          delay={225}
          render={
            <button
              type="button"
              className="task-title text-left text-sm leading-snug font-medium outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
              onClick={() => open?.(n)}
            />
          }
        >
          {n.title}
        </HoverCardTrigger>
        <HoverCardContent className="flex w-64 flex-col gap-1">
          <div className="flex items-center gap-2">
            <StageBadge stage={n.stage} />
            <span className="text-xs text-muted-foreground tabular-nums">第 {n.roundNo} 轮</span>
          </div>
          <p className="text-xs text-muted-foreground">最近进展 {relativeTime(n.lastProgressAt)}</p>
        </HoverCardContent>
      </HoverCard>
      <LineageChip lineage={lineage} onFocus={focusRequirement} onHover={hoverRequirement} />
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <StageBadge stage={n.stage} />
        <span className="tabular-nums">第 {n.roundNo} 轮</span>
        <span className="ml-auto tabular-nums">
          {step}/{stages.length}
        </span>
      </div>
      <Progress
        value={Math.round((step / stages.length) * 100)}
        aria-label={"主线进度 " + stageNames[n.stage!]}
        className="gap-0 [&_[data-slot=progress-indicator]]:bg-brand"
      />
      {sceneSlot != null && sceneSlot !== false && (
        <div className="absolute bottom-0 left-0 size-[50px] overflow-visible">{sceneSlot}</div>
      )}
    </FramePanel>
  )
}
