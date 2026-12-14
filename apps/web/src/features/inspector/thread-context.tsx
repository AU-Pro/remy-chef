import { useLayoutEffect, useRef, useState } from "react"
import { Bot, ChevronDown, ChevronUp, MessagesSquare, RefreshCw, UserRound } from "lucide-react"
import type { T3Link, ThreadMessageLimit, ThreadMessages } from "@remy/shared"
import { Blank, Failure, Loading } from "@/components/common"
import { Frame, FramePanel } from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import { api } from "@/lib/api"
import { OpenThread } from "./execution"

type ThreadContextProps = {
  taskId: string
  streamId: string
  link: T3Link
  title?: string
}

export function ThreadContext({ taskId, streamId, link, title }: ThreadContextProps) {
  if (!link.t3ThreadId || link.streamId !== streamId) return null
  return (
    <ConversationDialog
      key={JSON.stringify([taskId, streamId, link.id, link.environmentId, link.t3ThreadId])}
      taskId={taskId}
      streamId={streamId}
      link={link}
      title={title}
    />
  )
}

function Message({ role, text }: ThreadMessages["messages"][number]) {
  const [expanded, setExpanded] = useState(false)
  const user = role === "user"
  const Icon = user ? UserRound : Bot
  // Remy handoffs end with long CLI instructions. Keep the actual assignment in view.
  const taskHeading = "\n\nRemy Task："
  const taskStart = user && text.startsWith("所属项目：") ? text.indexOf(taskHeading) : -1
  const handoff = taskStart >= 0
  const excerpt = handoff ? text.slice(taskStart + taskHeading.length).split("\n\n当前执行线 ", 1)[0] : text
  const preview = handoff
    ? excerpt.slice(0, 160).split("\n", 4).join("\n")
    : excerpt.slice(0, 360).split("\n", 7).join("\n")
  const folded = text.length > (handoff ? 160 : 360) || text.split("\n", 8).length === 8
  return (
    <li className="relative flex min-w-0 gap-3 pb-6 last:pb-0 not-last:before:absolute not-last:before:inset-y-0 not-last:before:left-4 not-last:before:border-l not-last:before:border-border">
      <span aria-hidden className={"relative flex size-8 shrink-0 items-center justify-center rounded-full " +
        (user ? "bg-muted text-muted-foreground" : "bg-primary text-primary-foreground")}>
        <Icon className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
        <span className="flex min-h-8 items-center gap-2 font-semibold">
          {user ? "用户" : "T3 助手"}
          {handoff && <span className="text-xs font-normal text-muted-foreground">任务交接</span>}
        </span>
        <p className="w-full text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere select-text">
          {folded && !expanded ? preview.trimEnd() + "…" : text}
        </p>
        {folded && (
          <Button type="button" variant="ghost" size="sm" aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}>
            {expanded ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
            {expanded ? "收起" : "展开全文"}
          </Button>
        )}
      </div>
    </li>
  )
}

type Reading = {
  limit: ThreadMessageLimit
  messages?: ThreadMessages["messages"]
  error?: Error
  earlier?: boolean
}

function ConversationDialog({ taskId, streamId, link, title = "主线" }: ThreadContextProps) {
  const trigger = useRef<HTMLButtonElement>(null)
  const timeline = useRef<HTMLDivElement>(null)
  const request = useRef<AbortController | null>(null)
  const [reading, setReading] = useState<Reading>({ limit: "20" })
  const { limit, messages, error, earlier } = reading
  const next = limit === "20" ? "50" : limit === "50" ? "100" : null
  const loading = !messages && !error

  useLayoutEffect(() => () => request.current?.abort(), [])
  useLayoutEffect(() => {
    const viewport = timeline.current
    if (!messages?.length || !viewport) return
    viewport.scrollTop = earlier ? 0 : viewport.scrollHeight
  }, [messages, earlier])

  // Keep the transcript local to this dialog, outside the app's live query cache.
  async function read(limit: ThreadMessageLimit, earlier = false) {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    setReading({ limit, earlier })
    const path = "/tasks/" + encodeURIComponent(taskId) + "/streams/" +
      encodeURIComponent(streamId) + "/messages?limit=" + limit
    try {
      const data = await api<ThreadMessages>(path, "GET", undefined, { signal, cache: "no-store" })
      if (!signal.aborted) setReading({ limit, earlier, messages: data.messages })
    } catch {
      if (!signal.aborted) setReading({ limit, earlier, error: Error("无法读取对话，请检查 T3 会话和本机连接。") })
    }
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) void read("20")
        else request.current?.abort()
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setReading({ limit: "20" })
      }}
    >
      <DialogTrigger
        ref={trigger}
        render={<Button type="button" size="sm" variant="outline" className="ml-auto" />}
        onClick={(event) => {
          // Pin a hover-opened inspector before focus moves into the dialog.
          event.currentTarget.focus({ preventScroll: true })
        }}
      >
        <MessagesSquare aria-hidden />
        查看对话
      </DialogTrigger>
      <DialogContent size="lg" className="max-w-3xl! gap-3" initialFocus={timeline} finalFocus={trigger}>
        <DialogHeader>
          <DialogTitle className="line-clamp-2 pr-7 leading-snug wrap-anywhere">T3 对话 · {title}</DialogTitle>
          <div className="flex flex-wrap items-center gap-2">
            <DialogDescription className="mr-auto text-xs tabular-nums" aria-live="polite">
              {loading ? "正在读取对话…" : messages?.length ? "最近 " + messages.length + " 条消息" : "只读对话"}
            </DialogDescription>
            {next && messages?.length === Number(limit) && (
              <Button type="button" size="sm" variant="ghost" onClick={() => read(next, true)}>
                查看更多
              </Button>
            )}
            {earlier && !!messages?.length && (
              <Button type="button" size="sm" variant="ghost" onClick={() => setReading({ limit, messages })}>
                回到最新
              </Button>
            )}
            {!!messages?.length && (
              <Button type="button" size="sm" variant="outline" onClick={() => read(limit)}>
                <RefreshCw aria-hidden />
                刷新
              </Button>
            )}
            <OpenThread href={link.deepLink} />
          </div>
        </DialogHeader>
        <div className="flex h-[min(70dvh,44rem)] min-h-0 flex-col">
          <Frame spacing="sm" className="min-h-0 flex-1">
            <FramePanel
              ref={timeline}
              tabIndex={0}
              role="region"
              aria-label="对话记录"
              className="flex min-h-0 flex-col overflow-y-auto overscroll-contain focus-visible:outline-ring [scrollbar-gutter:stable]"
            >
              {error ? <Failure error={error} retry={() => read(limit, earlier)} />
                : !messages ? <Loading label="正在读取对话" />
                : !messages.length ? (
                  <Blank title="暂无消息" description="T3 有新消息后，刷新即可查看。"
                    mascot={false} action="刷新" actionIcon={<RefreshCw aria-hidden />} onClick={() => read(limit)} />
                ) : (
                  <ol className="mx-auto w-full max-w-2xl">
                    {messages.map((message, index) => <Message key={index} {...message} />)}
                  </ol>
                )}
            </FramePanel>
          </Frame>
        </div>
      </DialogContent>
    </Dialog>
  )
}
