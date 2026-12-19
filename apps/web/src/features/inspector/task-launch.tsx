import { createContext, useContext, useRef, useState, type ComponentProps, type ReactNode, type SyntheticEvent } from "react"
import type { ExecutionStream, T3Link } from "@remy/shared"
import { isHistoryShortcut } from "@/app/use-hotkeys"
import { SendT3Icon } from "@/components/scenes/rubber-hose-icons"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { LaunchDialog } from "./launch-dialog"

type LaunchProps = {
  taskId: string
  title: string
  historyScope?: string
  label?: string
  cardSize?: "xs" | "sm" | "icon"
  disabled?: boolean
  stream?: ExecutionStream
  link?: T3Link
}

function stopPropagation(event: SyntheticEvent) {
  event.stopPropagation()
}

type Request = Omit<ComponentProps<typeof LaunchDialog>, "onClosed">
const LaunchContext = createContext<((request: Request) => void) | null>(null)

function useLaunchDialog() {
  const [request, open] = useState<Request>()
  return {
    open,
    dialog: request && <LaunchDialog {...request} onClosed={() => open(undefined)} />,
  }
}

// A live update can move a card to a different column or temperature group.
// Keep the reviewed snapshot and the user's message on the stable surface.
export function TaskLaunchHost({ children }: { children: ReactNode }) {
  const { open, dialog } = useLaunchDialog()
  return (
    <LaunchContext.Provider value={open}>
      {children}
      {dialog}
    </LaunchContext.Provider>
  )
}

export function useTaskLaunch() {
  const open = useContext(LaunchContext)
  return ({ taskId, trigger }: { taskId: string; trigger: HTMLElement }) => {
    if (!open) return
    const retryMessage = { current: "" }
    open({
      taskId,
      retryMessage,
      finalFocus: () => trigger,
    })
  }
}

// A card always resolves the main stream, even if its status came from a batch.
export function TaskLaunch({ taskId, title, historyScope, label = "T3", cardSize, disabled, stream, link }: LaunchProps) {
  const local = useLaunchDialog()
  const open = useContext(LaunchContext) ?? local.open
  const trigger = useRef<HTMLButtonElement>(null)
  const retryMessage = useRef("")
  if (stream) {
    if (!link) label = "派发到 T3"
    else if (link.t3ThreadId) label = link.syncState === "stage_pending" ? "请 T3 补报" : "续发"
    else label = link.syncState === "error" ? "重试派发" : "核对派发"
  }

  const iconOnly = cardSize === "icon"
  const primary = cardSize || (stream?.kind === "main" && !link)
  const button = (
    <Button
      ref={trigger}
      type="button"
      size={iconOnly ? "icon-xs" : cardSize ?? (stream ? "sm" : "xs")}
      variant={iconOnly ? "ghost" : primary ? "default" : "outline"}
      title={cardSize && !iconOnly ? "发送到 T3 推进" : undefined}
      className="nodrag nopan nokey relative z-10"
      aria-label={stream ? undefined : "发送到 T3 · " + title}
      aria-haspopup="dialog"
      disabled={disabled}
      data-launch-task={taskId}
      onClick={(event) => {
        const surface = event.currentTarget.closest("[data-launch-surface]")
        open({
          taskId, streamId: stream?.id, historyScope, retryMessage,
          finalFocus: () => trigger.current
            ?? surface?.querySelector<HTMLButtonElement>(`[data-launch-task="${CSS.escape(taskId)}"]`)
            ?? surface?.querySelector<HTMLInputElement>('input[type="search"]'),
        })
      }}
    >
      <SendT3Icon />
      {!iconOnly && label}
    </Button>
  )

  return (
    <span className="contents" onPointerDown={stopPropagation} onClick={stopPropagation} onDoubleClick={stopPropagation}
      onKeyDown={(event) => {
        if (event.key !== "Escape" && !isHistoryShortcut(event.nativeEvent)) event.stopPropagation()
      }}>
      {iconOnly ? (
        <Tooltip>
          <TooltipTrigger render={button} />
          <TooltipContent>发送到 T3</TooltipContent>
        </Tooltip>
      ) : button}
      {local.dialog}
    </span>
  )
}
