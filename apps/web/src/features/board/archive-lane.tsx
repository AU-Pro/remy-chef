import { memo, useLayoutEffect, useRef, useState } from "react"
import { useDroppable } from "@dnd-kit/core"
import { Archive } from "lucide-react"
import { cn } from "cn"
import type { ArchivedTask, Project } from "@remy/shared"
import { CustomGlyph } from "@/components/project-identity"
import { Badge } from "@/components/reui/badge"
import { Frame, FrameDescription, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { signalCardStyle } from "@/components/signal-row"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import { laneStyle } from "./board-colors"
import type { BoardDensity } from "./use-board-density"
import "./archive-lane.css"

export function ArchiveHeader({ count }: { count: number }) {
  return (
    <div className="flex min-h-7 items-center gap-2 text-muted-foreground">
      <Archive className="size-4" aria-hidden />
      <FrameTitle>已归档</FrameTitle>
      <Badge variant="outline" className="tabular-nums">{count}</Badge>
    </div>
  )
}

const ArchiveCard = memo(function ArchiveCard({ task, project, full, hidden }: {
  task: ArchivedTask
  project: Project | null
  full?: boolean
  hidden?: boolean
}) {
  return (
    <FramePanel
      fit
      data-archived-id={task.id}
      data-signal-card=""
      data-card-wash={task.cardWash ?? undefined}
      style={signalCardStyle(task, project)}
      className={cn("flex shrink-0 flex-col gap-0.5 overflow-visible", hidden && "invisible")}
    >
      <div className={cn("text-sm leading-snug font-semibold wrap-anywhere", !full && "line-clamp-2")} title={task.title}>
        {task.icon && <CustomGlyph icon={task.icon} color={task.iconColor} className="mr-1 align-text-bottom" />}
        {task.title}
      </div>
      <time dateTime={task.archivedAt} className="signal-meta text-xs text-muted-foreground tabular-nums">
        {new Date(task.archivedAt).toLocaleString("zh-CN")} 归档
      </time>
    </FramePanel>
  )
})

function ArchiveHistory({ tasks, project }: { tasks: ArchivedTask[]; project: Project | null }) {
  return (
    <Frame variant="ghost" spacing="xs" className="min-h-0 gap-2 overflow-y-auto overscroll-contain">
      {tasks.map((task) => <ArchiveCard key={task.id} task={task} project={project} full />)}
    </Frame>
  )
}

export function ArchiveLane({ dropId, tasks, project, density, matrix = false }: {
  dropId: string
  tasks: ArchivedTask[]
  project: Project | null
  density: BoardDensity
  matrix?: boolean
}) {
  const { setNodeRef, isOver } = useDroppable({ id: dropId })
  const viewport = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const [previewCount, setPreviewCount] = useState(1)
  const [visible, setVisible] = useState(0)
  const name = project?.name ?? "无项目"

  useLayoutEffect(() => {
    const area = viewport.current
    const stack = list.current
    const button = more.current
    if (!area || !stack || !button) return
    const measure = () => {
      const bottom = area.getBoundingClientRect().bottom
      if (stack.getBoundingClientRect().bottom <= bottom) {
        // Only mount enough history to find the first overflow, even on a long-lived project.
        if (stack.children.length < tasks.length) setPreviewCount(stack.children.length * 2)
        else setVisible(tasks.length)
        return
      }
      // All rectangles include zoom. The next card's top includes the actual gap.
      const limit = bottom - button.getBoundingClientRect().height
      let count = 0
      while (count + 1 < stack.children.length && stack.children[count + 1].getBoundingClientRect().top <= limit)
        count++
      setVisible(count)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    observer.observe(stack)
    observer.observe(button)
    return () => observer.disconnect()
  }, [tasks, density, previewCount])

  return (
    <Frame
      ref={setNodeRef}
      data-archive-lane={project?.id ?? "none"}
      data-archive-over={isOver || undefined}
      variant={matrix ? "ghost" : "default"}
      spacing={matrix || density === "compact" ? "xs" : "sm"}
      style={matrix ? undefined : laneStyle("muted")}
      className="board-col pointer-events-auto min-h-0 shrink-0"
      role="group"
      aria-label={name + " · 已归档"}
    >
      {!matrix && (
        <FrameHeader data-archive-header className="shrink-0 gap-0.5">
          <ArchiveHeader count={tasks.length} />
          <FrameDescription className="text-xs">最近归档的排在最前</FrameDescription>
        </FrameHeader>
      )}
      {/* The active lanes set the row height. This column only uses the resulting space. */}
      <div className="relative min-h-0 flex-1">
        <div ref={viewport} data-archive-viewport className="absolute inset-x-0 top-1 bottom-1.5 overflow-clip">
          {!tasks.length ? (
            <div className="flex min-h-10 items-center justify-center text-xs text-muted-foreground">
              拖入任务以归档
            </div>
          ) : (
            <>
              <div ref={list} className="flex flex-col gap-(--board-card-gap)">
                {tasks.slice(0, previewCount).map((task, index) => (
                  <ArchiveCard key={task.id} task={task} project={project} hidden={index >= visible} />
                ))}
              </div>
              <Dialog>
                <DialogTrigger
                  render={
                    <Button
                      ref={more}
                      type="button"
                      size="sm"
                      variant="outline"
                      className={cn("absolute inset-x-0 bottom-0", visible >= tasks.length && "invisible")}
                    />
                  }
                >
                  展开更多
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>{name} · 已归档</DialogTitle>
                    <DialogDescription>共 {tasks.length} 个任务，按归档时间从新到旧排列。</DialogDescription>
                  </DialogHeader>
                  <ArchiveHistory tasks={tasks} project={project} />
                </DialogContent>
              </Dialog>
            </>
          )}
        </div>
      </div>
    </Frame>
  )
}
