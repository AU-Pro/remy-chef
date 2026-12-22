import { createContext, lazy, Suspense, useContext, useState, type ReactNode } from "react"
import type { WorkNode } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

const TaskLogDialog = lazy(() => import("./task-log-dialog"))

export type LogRequest = Pick<WorkNode, "id" | "title"> & { trigger: HTMLButtonElement }
const LogContext = createContext<((request: LogRequest) => void) | null>(null)

// Stage changes can move a task to another lane and unmount its card.
export function TaskLogHost({ children }: { children: ReactNode }) {
  const [request, open] = useState<LogRequest>()
  return (
    <LogContext.Provider value={open}>
      {children}
      {request && (
        <Suspense fallback={null}>
          <TaskLogDialog request={request} onClosed={() => open(undefined)} />
        </Suspense>
      )}
    </LogContext.Provider>
  )
}

export function TaskLogButton({ node, card, disabled }: {
  node: WorkNode
  card?: boolean
  disabled?: boolean
}) {
  const open = useContext(LogContext)
  return (
    <Tooltip onOpenChange={(_, details) => {
      // Restoring keyboard focus shows the tooltip. Let the next Escape close the inspector.
      if (!card && details.reason === "escape-key") {
        details.cancel()
        details.allowPropagation()
      }
    }}>
      <TooltipTrigger render={
        <Button type="button" variant="ghost" size={card ? "icon-xs" : "icon-sm"}
          className={card ? "ml-auto" : undefined}
          aria-label={card ? "执行日志 · " + node.title : "执行日志"}
          aria-haspopup="dialog"
          data-log-task={node.id}
          disabled={disabled}
          onClick={(event) => open?.({ id: node.id, title: node.title, trigger: event.currentTarget })}
        />
      }>
        <img src="/scenes/stage/plan.png" srcSet="/scenes/stage/plan.png 1x, /scenes/stage/plan@2x.png 2x"
          width={18} height={18} alt="" aria-hidden draggable={false} data-icon="inline-start"
          className="rh-art shrink-0 select-none" />
      </TooltipTrigger>
      <TooltipContent>执行日志</TooltipContent>
    </Tooltip>
  )
}
