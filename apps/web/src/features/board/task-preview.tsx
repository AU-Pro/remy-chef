import { useState, type RefObject } from "react"
import { stageNames, type Board, type BoardTask, type WorkNode } from "@remy/shared"
import { modKey } from "@/app/use-hotkeys"
import { SignalTitle } from "@/components/signal-row"
import { KanbanItemHandle } from "@/components/reui/kanban"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { ExecutionData, ThreadStatus, threadUrl } from "@/features/inspector/execution"

export function TaskPreview({
  anchor,
  task,
  lineage,
  disabled,
  open,
}: {
  anchor: RefObject<HTMLDivElement | null>
  task: BoardTask
  lineage?: Board["lineage"][string]
  disabled: boolean
  open?: (task: WorkNode) => void
}) {
  const [shown, setShown] = useState(false)
  const url = threadUrl(task.t3DeepLink)
  const stalled = task.status === "open" && task.attention.stalledDays > 0
    ? `已停滞 ${task.attention.stalledDays} 天` : null
  return (
    <HoverCard open={shown && !disabled} onOpenChange={setShown}>
      {/* The title's stretched hit area covers the face. Space drags, Enter opens. */}
      <KanbanItemHandle
        render={({ onMouseDown, onTouchStart, onKeyDown }) => (
          <HoverCardTrigger
            delay={300}
            title={stalled ? task.title + " · " + stalled : task.title}
            render={<button type="button" disabled={disabled} onMouseDown={onMouseDown} onTouchStart={onTouchStart}
              aria-keyshortcuts="Space Enter"
              onKeyDown={(event) => { if (event.code === "Space") onKeyDown?.(event) }} />}
            className="task-title block max-w-full text-left outline-none after:absolute after:inset-0 after:z-1 after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset disabled:pointer-events-none"
            onClick={(event) => {
              setShown(false)
              if (url && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                window.open(url, "_self")
              } else open?.(task)
            }}
          >
            <SignalTitle node={task} />
          </HoverCardTrigger>
        )}
      />
      <HoverCardContent
        anchor={anchor}
        side="right"
        sideOffset={16}
        className="flex max-h-(--available-height) flex-col gap-2 overflow-auto"
        aria-label="Task process 预览"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium">Task process 预览</span>
          <span className="text-xs text-muted-foreground">Esc 收起</span>
        </div>
        {stalled && <span className="text-xs text-muted-foreground tabular-nums">{stalled}</span>}
        {lineage?.origin && <span className="truncate text-xs">来源 · {lineage.origin.title}</span>}
        {lineage?.requirement && <span className="truncate text-xs">所属需求 · {lineage.requirement.title}</span>}
        <ExecutionData taskId={task.id}>
          {({ streams, links }) => {
            const active = streams.filter((stream) => !stream.cancelledAt && !stream.handoffReadyAt)
            return (
              <>
                {active.slice(0, 4).map((stream) => {
                  const link = links.find((item) => item.streamId === stream.id)
                  return (
                    <div key={stream.id} className="flex items-center gap-2 text-xs">
                      <span className="min-w-0 flex-1 truncate">
                        {stream.kind === "main" ? "主线" : stream.title}
                      </span>
                      <span>{stageNames[stream.stage]}</span>
                      {link && <ThreadStatus link={link} />}
                    </div>
                  )
                })}
                {active.length > 4 && <span className="text-xs">还有 {active.length - 4} 个批次</span>}
                {task.t3Summary && (
                  <p className="line-clamp-3 wrap-anywhere">{task.t3Summary}</p>
                )}
                <span className="text-xs text-muted-foreground">
                  {url ? modKey() + " + 点击直达 T3" : "点击标题查看详情，点「执行日志」查看 T3 批次"}
                </span>
              </>
            )
          }}
        </ExecutionData>
      </HoverCardContent>
    </HoverCard>
  )
}
