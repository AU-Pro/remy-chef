import { useState } from "react"
import { stageNames, type WorkNode } from "@remy/shared"
import { modKey } from "@/app/use-hotkeys"
import { KanbanItemHandle } from "@/components/reui/kanban"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { ExecutionData, ThreadStatus, threadUrl } from "@/features/inspector/execution"

export function TaskPreview({
  task,
  disabled,
  open,
}: {
  task: WorkNode
  disabled: boolean
  open?: (task: WorkNode) => void
}) {
  const [shown, setShown] = useState(false)
  const url = threadUrl(task.t3DeepLink)
  return (
    <HoverCard open={shown && !disabled} onOpenChange={setShown}>
      {/* The title's stretched hit area covers the face. Keep keyboard dragging on the grip. */}
      <KanbanItemHandle
        render={({ onMouseDown, onTouchStart }) => (
          <HoverCardTrigger
            delay={300}
            render={<button type="button" disabled={disabled} onMouseDown={onMouseDown} onTouchStart={onTouchStart} />}
            className="task-title text-left wrap-anywhere outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset disabled:pointer-events-none"
            onClick={(event) => {
              setShown(false)
              if (url && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                window.open(url, "_self")
              } else open?.(task)
            }}
          >
            {task.title}
          </HoverCardTrigger>
        )}
      />
      <HoverCardContent
        side="right"
        sideOffset={16}
        className="flex max-h-(--available-height) flex-col gap-2 overflow-auto"
        aria-label="Task process 预览"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium">Task process 预览</span>
          <span className="text-xs text-muted-foreground">Esc 收起</span>
        </div>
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
                  {url ? modKey() + " + 点击直达 T3" : "点击查看详情与 T3 批次"}
                </span>
              </>
            )
          }}
        </ExecutionData>
      </HoverCardContent>
    </HoverCard>
  )
}
