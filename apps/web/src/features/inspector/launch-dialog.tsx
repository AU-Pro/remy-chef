import { useEffect, useState, type RefObject } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { toast } from "sonner"
import { streamDispatch, type HandoffPreview, type TaskExecution } from "@remy/shared"
import { Failure, Field, Loading } from "@/components/common"
import { Alert, AlertDescription } from "@/components/reui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Textarea } from "@/components/ui/textarea"
import { api, ApiFailure, refresh, write } from "@/lib/api"
import { flushVersion } from "./target-version"
import { drafts } from "@/lib/drafts"
import { OpenThread, ThreadStatus } from "./execution"
import { SendT3Icon, kindIcons } from "@/components/scenes/rubber-hose-icons"

async function saveTask(taskId: string) {
  await drafts.flush(taskId)
  await flushVersion(taskId)
  const edit = drafts.entries.get(taskId)
  if (edit && edit.value !== edit.base) throw Error("请先保存 Task 标题和正文，再派发。")
}

const dialogTitles = {
  dispatch: "确认派发到 T3",
  retry: "核对并重试派发",
  send: "续发到 T3",
  sync: "核对 T3 会话",
  thaw: "解冻后发送到 T3",
  configure: "需要配置 T3 项目",
  blocked: "核对 T3 项目与任务",
}

export function LaunchDialog({
  taskId, streamId, historyScope, finalFocus, retryMessage, onClosed,
}: {
  taskId: string
  streamId?: string
  historyScope?: string
  finalFocus: () => HTMLElement | null | undefined
  retryMessage: RefObject<string>
  onClosed: () => void
}) {
  const [open, setOpen] = useState(true)
  const [editing, setEditing] = useState(false)
  const [message, setMessage] = useState<string>()
  const [baseRef, setBaseRef] = useState<string>()
  const [changed, setChanged] = useState(false)
  const path = "/tasks/" + taskId + "/t3/preview" + (streamId ? "?streamId=" + encodeURIComponent(streamId) : "")
  // Keep the snapshot the user actually read. Live updates must not replace it
  // just as the user confirms. The server rejects a superseded version.
  const query = useQuery({
    queryKey: [path],
    // Saving a draft refreshes live queries. This snapshot must never join
    // that refresh while it is itself waiting for the draft to finish saving.
    enabled: false,
    gcTime: 0,
    queryFn: async () => {
      await saveTask(taskId)
      return api<HandoffPreview>(path)
    },
  })
  const { refetch } = query
  useEffect(() => { void refetch() }, [refetch, path])
  const preview = query.data
  const mode = preview?.mode
  const link = preview?.link
  const config = preview?.configuration
  const dispatch = mode === "dispatch" || mode === "retry"
  const gap = mode === "send" && link?.syncState === "stage_pending"
  let initialMessage = ""
  if (gap) initialMessage = "请核对本轮实际进度，补报已完成的阶段、摘要和交付证据。"
  else if (mode === "send") initialMessage = "请按最新 Task 和本次执行范围继续工作，并回报实际进展。"
  else if (mode === "retry") initialMessage = retryMessage.current
  const note = message ?? initialMessage
  const start = baseRef ?? link?.dispatchBaseRef ?? "HEAD"

  // A second click on the control that just refreshed the preview must
  // not activate a newly mounted dispatch/send button in the same spot.
  const [reviewing, setReviewing] = useState(false)
  useEffect(() => {
    if (!reviewing || query.isFetching) return
    const timer = window.setTimeout(() => setReviewing(false), 500)
    return () => window.clearTimeout(timer)
  }, [reviewing, query.isFetching])

  const action = useMutation({
    mutationFn: async (command: "submit" | "sync" | "thaw" | FormData) => {
      if (!preview) return
      const url = "/streams/" + preview.stream.id
      if (command instanceof FormData && config) {
        await api("/projects/" + config.id, "PATCH", Object.fromEntries(command))
      } else if (command === "thaw") {
        // Move the row before the dialog restores focus to the new group or search.
        await write("/evolution/unfreeze", "POST", { nodeIds: [taskId] }, historyScope)
      } else if (command === "sync") {
        await api(url + "/sync", "POST", {})
      } else if (command === "submit") {
        await saveTask(taskId)
        const expectedVersion = preview.version
        if (mode === "send") {
          return api<TaskExecution>(url + "/send", "POST", { message: note.trim(), expectedVersion })
        }
        const input = streamDispatch.safeParse({
          baseRef: start,
          retry: mode === "retry" || undefined,
          message: note.trim() || undefined,
          expectedVersion,
        })
        if (!input.success) throw Error("请填写有效的分支、标签或提交号。")
        return api<TaskExecution>(url + "/dispatch", "POST", input.data)
      }
    },
    onSuccess: async (execution, command) => {
      if (command !== "thaw") setChanged(true)
      if (!execution) {
        setEditing(false)
        setReviewing(true)
        await refetch()
        return
      }
      const result = execution.links.find((item) => item.streamId === preview?.stream.id)
      retryMessage.current = result?.t3ThreadId ? "" : note
      if (mode === "send") toast.success("已续发到 T3")
      else if (result?.t3ThreadId) toast.success("已关联 T3 会话")
      else toast.warning(result?.lastError ?? "派发未确认，请先同步。")
      setOpen(false)
    },
  })

  const busy = action.isPending || query.isFetching
  const refreshRequired = action.error instanceof ApiFailure && action.error.status === 409
  const reload = () => {
    action.reset()
    setReviewing(true)
    void refetch()
  }
  let title = mode ? dialogTitles[mode] : "核对 T3 任务"
  let description = "核对任务和目标。只有确认派发或发送才会触发执行。"
  if (editing) {
    title = "编辑项目"
    description = "修改将用于这个项目之后的新派发。保存后请重新核对。"
  } else if (gap) {
    title = "请 T3 补报阶段"
    description = "原会话尚未回报阶段。请核对当前进度和补报要求。"
  } else if (mode === "retry") {
    description = "先按原编号查找会话。找到后只关联，确认未找到时才重新派发。"
  } else if (mode === "dispatch") {
    description = "确认后将在独立工作树中执行，并按阶段回报进展。"
  } else if (mode === "send") {
    description = "将下方内容发给原会话，继续执行并回报阶段。"
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!action.isPending) setOpen(next) }}
      onOpenChangeComplete={(shown) => {
        if (!shown) {
          onClosed()
          if (changed || action.error) void refresh()
        }
      }}
    >
      <DialogContent size="lg" finalFocus={finalFocus} showCloseButton={!action.isPending}
        className="h-[clamp(360px,calc(100dvh-160px),700px)] gap-3">
        <DialogHeader className="flex-row items-center gap-3">
          <SendT3Icon className="size-9" />
          <div className="flex min-w-0 flex-col gap-1 pr-6">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </div>
        </DialogHeader>
        <div key={editing ? "settings" : "handoff"}
          className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-1 wrap-anywhere [scrollbar-gutter:stable]">
          {query.error ? <Failure error={query.error} retry={reload} />
            : !preview || query.isFetching ? <Loading label="正在核对 T3 项目与任务" />
            : editing && config ? (
              <form
                id="t3-project-settings"
                className="flex flex-col gap-3"
                onSubmit={(event) => {
                  event.preventDefault()
                  action.mutate(new FormData(event.currentTarget))
                }}
              >
                <span className="font-medium">{config.name}</span>
                <Field label="本机目录">
                  <Input size="sm" name="localPath" defaultValue={config.localPath ?? ""} placeholder="Git 项目绝对路径" />
                </Field>
                <Field label="T3 项目标识（填写后优先使用）">
                  <Input size="sm" name="t3ProjectId" defaultValue={config.t3ProjectId ?? ""} />
                </Field>
                <Field label="T3 环境标识（可选）">
                  <Input size="sm" name="t3EnvironmentId" defaultValue={config.t3EnvironmentId ?? ""} />
                </Field>
              </form>
            ) : (
              <>
                {preview.issue && (
                  <Alert variant="info" role="status">
                    <AlertDescription>{preview.issue}</AlertDescription>
                  </Alert>
                )}
                {link && (
                  <div className="flex flex-wrap items-center gap-2">
                    <ThreadStatus link={link} />
                    <OpenThread href={link.deepLink} />
                    {link.lastError && <p className="text-xs text-muted-foreground">{link.lastError}</p>}
                  </div>
                )}
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5" aria-label="执行目标">
                  {preview.sections.filter((part) => !part.nodeKind).map(({ heading, content }) => (
                    <div key={heading} className="contents">
                      <dt className="text-muted-foreground">{heading}</dt>
                      <dd className="whitespace-pre-wrap">{content}</dd>
                    </div>
                  ))}
                </dl>
                {dispatch && (
                  <Field label="工作树起点（分支、标签或提交号）">
                    <Input size="sm" value={start} disabled={busy} onChange={(event) => setBaseRef(event.target.value)} />
                  </Field>
                )}
                {(dispatch || mode === "send") && (
                  <Field label={dispatch ? "补充执行范围与验收要求（可选）" : "消息"}>
                    <Textarea
                      value={note}
                      disabled={busy}
                      onChange={(event) => setMessage(event.target.value)}
                      placeholder="说明这次要处理的内容和限制…"
                    />
                  </Field>
                )}
                <Separator />
                <dl className="flex flex-col gap-4" aria-label="交接内容">
                  {preview.sections.map(({ nodeKind, heading, content }) => {
                    if (!nodeKind) return null
                    const Icon = kindIcons[nodeKind]
                    return (
                      <div key={heading} className="flex min-w-0 flex-col gap-1.5">
                        <dt className="flex items-center gap-1.5 font-semibold">
                          <Icon />
                          {heading}
                        </dt>
                        <dd className="ml-2 border-l border-border pl-4 leading-relaxed whitespace-pre-wrap">
                          {content}
                        </dd>
                      </div>
                    )
                  })}
                </dl>
              </>
            )}
        </div>
        {action.error && (
          <Alert variant="destructive" role="status">
            <AlertDescription>{action.error.message}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button type="button" size="sm" variant="outline" disabled={action.isPending}
            onClick={() => {
              if (editing) {
                setEditing(false)
                action.reset()
              } else setOpen(false)
            }}>
            取消
          </Button>
          {!query.error && preview && (
            editing ? (
              <Button type="submit" form="t3-project-settings" size="sm" disabled={busy}>保存并核对</Button>
            ) : refreshRequired ? (
              <Button type="button" size="sm" disabled={busy} onClick={reload}>刷新预览</Button>
            ) : (
              <>
                {config && (mode === "dispatch" || mode === "configure") && (
                  <Button type="button" size="sm" variant="outline" disabled={busy}
                    onClick={() => { action.reset(); setEditing(true) }}>
                    编辑项目
                  </Button>
                )}
                {mode === "thaw" && (
                  <Button type="button" size="sm" disabled={busy} onClick={() => action.mutate("thaw")}>
                    解冻并核对
                  </Button>
                )}
                {(mode === "sync" || mode === "retry") && (
                  <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => action.mutate("sync")}>
                    同步核对
                  </Button>
                )}
                {(dispatch || mode === "send") && (
                  <Button
                    type="button"
                    size="sm"
                    className="remy-key-btn"
                    disabled={busy || reviewing || (mode === "send" && !note.trim())}
                    onClick={() => action.mutate("submit")}
                  >
                    {action.isPending ? "处理中…" : mode === "send" ? "发送" : mode === "retry" ? "确认重试" : "确认派发"}
                  </Button>
                )}
              </>
            )
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
