import { memo, useEffect, useState, useSyncExternalStore, type RefObject } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { cn } from "cn"
import { toast } from "sonner"
import {
  DEFAULT_T3_ENGINE, extractMediaImages, type HandoffSection,
  WORKFLOW_MODE_DIRECTIVES,
  normalizeT3Engine,
  streamDispatch,
  t3EngineShortLabel,
  type HandoffPreview,
  type T3Engine,
  type TaskExecution,
  type ThreadEngineResult,
} from "@remy/shared"
import { EngineEditor, readLastEngine, writeLastEngine } from "@/components/t3/engine-editor"
import { Failure, Field, Loading } from "@/components/common"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { ProjectForm, type ProjectInput } from "@/features/dock/project-dialog"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Textarea } from "@/components/ui/textarea"
import { MarkdownPreview } from "@/components/markdown"
import { api, ApiFailure, refresh, write } from "@/lib/api"
import { flushVersion } from "./target-version"
import { drafts } from "@/lib/drafts"
import { hasNodeUploadErrors, isNodeUploading, mediaVersion, subscribeMedia, waitForNodeUploads } from "@/lib/media"
import { OpenThread, ThreadStatus } from "./execution"
import { SendT3Icon, kindIcons } from "@/components/scenes/rubber-hose-icons"

async function saveTask(taskId: string) {
  await waitForNodeUploads(taskId)
  if (hasNodeUploadErrors(taskId)) throw Error("有图片上传失败，请重试或关闭后再派发。")
  await drafts.flush(taskId)
  await flushVersion(taskId)
  const edit = drafts.entries.get(taskId)
  if (edit && edit.value !== edit.base) throw Error("请先保存 Task 标题和正文，再派发。")
}

const sourceNames = { task: "任务", requirement: "上游需求", origin: "上游来源" } as const

function HandoffText({ content, format }: { content: string; format?: HandoffSection["format"] }) {
  if (format === "markdown") return <MarkdownPreview text={content} localMediaOnly />
  return content
}

function HandoffImages({ preview }: { preview: HandoffPreview }) {
  const shown = new Set<string>()
  for (const section of preview.sections) {
    if (section.format !== "markdown") continue
    for (const image of extractMediaImages(section.content)) shown.add(image.url)
  }
  const missing = preview.media.filter((item) => !item.available)
  const extra = preview.media.filter((item) => item.available && !shown.has(item.url))
  if (!missing.length && !extra.length) return null
  return (
    <div className="flex min-w-0 flex-col gap-3" aria-label="交接图片">
      {missing.map((item) => (
        <Alert key={item.url} variant="warning" role="status">
          <TriangleAlert />
          <AlertTitle>缺失图片{item.source ? " · " + sourceNames[item.source] : ""}</AlertTitle>
        </Alert>
      ))}
      {extra.map((item) => (
        <div key={item.url} className="flex min-w-0 flex-col gap-1">
          <p className="text-xs text-muted-foreground">{item.source ? sourceNames[item.source] : "图片"}</p>
          <MarkdownPreview text={"![](" + item.url + ")"} localMediaOnly />
        </div>
      ))}
    </div>
  )
}

// The old 11:9 split shared only the width left after the gap.
const handoffColumns = "md:grid md:[--handoff-gap:1rem] md:gap-(--handoff-gap) md:grid-cols-[minmax(0,1fr)_calc((100%_-_var(--handoff-gap))*0.45_-_20px)]"
const handoffPane = "flex min-h-0 min-w-0 flex-col p-1 md:overflow-y-auto md:overscroll-contain md:[scrollbar-gutter:stable]"

const HandoffDetails = memo(function HandoffDetails({ preview }: { preview: HandoffPreview }) {
  return (
    <section aria-label="交接内容" tabIndex={0}
      className={cn(
        handoffPane,
        "gap-4 max-md:mt-4 max-md:border-t max-md:pt-4 md:border-l md:pl-4",
        "[&_.markdown>:last-child]:mb-0 [&_.markdown_table]:block [&_.markdown_table]:overflow-x-auto",
      )}>
      <h3 className="font-semibold tracking-tight">核对卡片详情、项目说明与上游内容</h3>
      <dl className="flex min-w-0 flex-col gap-3 divide-y">
        {preview.sections.map(({ nodeKind, heading, content, format }) => {
          if (!nodeKind) return null
          const Icon = kindIcons[nodeKind]
          return (
            <div key={heading} className="flex min-w-0 flex-col gap-1.5 pb-3 last:pb-0">
              <dt className="flex items-center gap-1.5 font-medium">
                <Icon />{heading}
              </dt>
              <dd className={cn("min-w-0 leading-relaxed", format !== "markdown" && "whitespace-pre-wrap")}>
                <HandoffText content={content} format={format} />
              </dd>
            </div>
          )
        })}
      </dl>
      <HandoffImages preview={preview} />
    </section>
  )
})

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
  useSyncExternalStore(subscribeMedia, mediaVersion)
  const [open, setOpen] = useState(true)
  const [editing, setEditing] = useState(false)
  const [message, setMessage] = useState<string>()
  const [worktree, setWorktree] = useState<boolean>()
  const [branch, setBranch] = useState<string>()
  const [baseRef, setBaseRef] = useState<string>()
  const [changed, setChanged] = useState(false)
  const [lastEngine] = useState(readLastEngine)
  const [selectedEngine, setSelectedEngine] = useState<T3Engine | null>(null)
  const [projectValid, setProjectValid] = useState(true)
  const [engineValid, setEngineValid] = useState(true)
  const [liveEngine, setLiveEngine] = useState<ThreadEngineResult | null>(null)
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
  const preferred = mode === "retry" ? link?.dispatchEngine : preview?.projectDefaultEngine ?? lastEngine
  const activeEngine = selectedEngine ?? preferred ?? preview?.defaultEngine ?? DEFAULT_T3_ENGINE
  const engineSource = selectedEngine ? "本次选择"
    : preview?.engineSource === "dispatch" ? "原派发"
    : preview?.engineSource === "project" ? "项目默认"
    : mode === "dispatch" && lastEngine ? "本机最近选择" : "系统默认"
  useEffect(() => setLiveEngine(null), [preview])
  const config = preview?.configuration
  const handoff = query.error || query.isFetching || editing ? undefined : preview
  const dispatch = mode === "dispatch" || mode === "retry"
  const gap = mode === "send" && link?.syncState === "stage_pending"
  let initialMessage = ""
  if (gap) initialMessage = "请核对本轮实际进度，补报已完成的阶段、摘要和交付证据。"
  else if (mode === "send") initialMessage = "请按最新 Task 和本次执行范围继续工作，并回报实际进展。"
  else if (mode === "retry") initialMessage = retryMessage.current
  const note = message ?? initialMessage
  const isolated = worktree ?? (link?.dispatchWorktree !== 0)
  const requestedBranch = branch ?? link?.dispatchBranch ?? ""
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
    mutationFn: async (command: "submit" | "sync" | "thaw" | ProjectInput | { registerProject: string }) => {
      if (!preview) return
      const url = "/streams/" + preview.stream.id
      if (typeof command === "object" && "name" in command) {
        if (config) await api("/projects/" + config.id, "PATCH", command)
      } else if (command === "thaw") {
        // Move the row before the dialog restores focus to the new group or search.
        await write("/evolution/unfreeze", "POST", { nodeIds: [taskId] }, historyScope)
      } else if (command === "sync") {
        await api(url + "/sync", "POST", {})
      } else {
        await saveTask(taskId)
        const expectedVersion = preview.version
        if (mode === "send") {
          return api<TaskExecution>(url + "/send", "POST", { message: note.trim(), expectedVersion })
        }
        const input = streamDispatch.safeParse({
          worktree: isolated,
          baseRef: isolated ? start : undefined,
          branch: isolated ? requestedBranch.trim() : undefined,
          registerProject: typeof command === "object" ? command.registerProject : undefined,
          retry: mode === "retry" || undefined,
          message: note.trim() || undefined,
          expectedVersion,
          engine: normalizeT3Engine(activeEngine),
        })
        if (!input.success) throw Error("请填写有效的分支、标签或提交号。")
        return api<TaskExecution>(url + "/dispatch", "POST", input.data)
      }
    },
    onError: (error) => {
      if (error instanceof ApiFailure && error.code === "t3_project_unregistered") setReviewing(true)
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
      if (!result?.t3ThreadId || result.lastError ||
          (result.syncState !== "synced" && result.syncState !== "stage_pending")) {
        toast.warning(result?.lastError ?? "会话状态未确认，请先同步核对。")
      } else if (mode === "send") {
        toast.success("已续发到 T3")
      } else {
        toast.success("已关联 T3 会话")
        if (result.dispatchEngine) writeLastEngine(result.dispatchEngine)
      }
      setOpen(false)
    },
  })

  const busy = action.isPending || query.isFetching
  const conflict = action.error instanceof ApiFailure && action.error.status === 409 ? action.error : null
  const registration = conflict?.code === "t3_project_unregistered"
    ? (conflict.details as { directory: string }).directory : null
  let submitLabel = `用 ${t3EngineShortLabel(activeEngine)} 派发`
  if (mode === "send") submitLabel = "发送"
  if (mode === "retry") submitLabel = `用 ${t3EngineShortLabel(activeEngine)} 重试`
  if (registration) submitLabel = "注册并派发"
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
    description = "核对后发送，T3 会按阶段回报。"
  } else if (mode === "send") {
    description = "将下方内容发给原会话，继续执行并回报阶段。"
  }

  return (
    <Dialog
      open={open}
      disablePointerDismissal={reviewing}
      onOpenChange={(next) => { if (!action.isPending) setOpen(next) }}
      onOpenChangeComplete={(shown) => {
        if (!shown) {
          onClosed()
          if (changed || action.error) void refresh()
        }
      }}
    >
      <DialogContent size="lg" finalFocus={finalFocus} showCloseButton={!action.isPending}
        className={cn("gap-3", !editing && "max-w-[1040px]!")}>
        <DialogHeader className="flex-row items-center gap-3">
          <SendT3Icon className="size-9" />
          <div className="flex min-w-0 flex-col gap-1 pr-6">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </div>
        </DialogHeader>
        <div key={editing ? "settings" : "handoff"} className={cn(
          "-mx-1 min-h-0 max-h-[680px] overflow-y-auto overscroll-contain wrap-anywhere",
          handoff && handoffColumns, handoff && "md:grid-rows-1 md:overflow-visible",
        )}>
          {query.error ? <Failure error={query.error} retry={reload} />
            : !preview || query.isFetching ? <Loading label={isNodeUploading(taskId) ? "正在等待图片上传" : "正在核对 T3 项目与任务"} />
            : editing && config ? (
              <div className="p-1">
                <ProjectForm id="t3-project-settings" project={config} busy={busy} onSubmit={action.mutate} onValidityChange={setProjectValid} />
              </div>
            ) : (
              <section className={cn(handoffPane, "gap-3")} aria-label="执行设置">
                {preview.issue && (
                  <Alert variant="info" role="status">
                    <AlertDescription>{preview.issue}</AlertDescription>
                  </Alert>
                )}
                {preview.targetChanged && (
                  <Alert variant="info" role="status">
                    <AlertDescription>项目配置已变更。本次仍使用原派发目标，不会切换到新项目。</AlertDescription>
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
                  {preview.sections.filter((part) => !part.nodeKind).map(({ heading, content, format }) => (
                    <div key={heading} className="contents">
                      <dt className="text-muted-foreground">{heading}</dt>
                      <dd className={format === "markdown" ? "min-w-0" : "min-w-0 whitespace-pre-wrap"}>
                        <HandoffText content={content} format={format} />
                      </dd>
                    </div>
                  ))}
                </dl>
                {(dispatch || mode === "send" || mode === "sync") && <Separator />}
                {dispatch && (
                  <div className="flex flex-col gap-2">
                    <span className="text-xs font-medium text-muted-foreground">T3 主控</span>
                    <EngineEditor
                      value={activeEngine}
                      onChange={setSelectedEngine}
                      onValidityChange={setEngineValid}
                      allowInherit={false}
                      disabled={busy}
                    />
                    <p className="text-xs text-muted-foreground">
                      来源：{engineSource}
                    </p>
                    {WORKFLOW_MODE_DIRECTIVES[activeEngine.workflowMode] && (
                      <p className="text-xs text-muted-foreground">{WORKFLOW_MODE_DIRECTIVES[activeEngine.workflowMode]}</p>
                    )}
                    {t3EngineShortLabel(activeEngine) !== "Codex" && (
                      <p className="text-xs text-muted-foreground">自定义或非默认主控可能受目标环境的工作流规则影响。</p>
                    )}
                    {mode === "retry" && (
                      <p className="text-xs text-muted-foreground">将优先查回原会话。确认未找到后才会按当前主控重新派发。</p>
                    )}
                  </div>
                )}
                {(mode === "send" || mode === "sync") && (
                  <div className="flex flex-col gap-2">
                    <span className="text-xs font-medium text-muted-foreground">当前绑定主控</span>
                    {link?.dispatchEngine ? (
                      <p className="text-sm">
                        {link.dispatchEngine.providerInstanceId} · {link.dispatchEngine.model}
                        {link.dispatchEngine.options.map((item) => ` · ${item.id}=${item.value}`).join("")}
                      </p>
                    ) : liveEngine?.engine ? (
                      <p className="text-sm">
                        {liveEngine.engine.providerInstanceId} · {liveEngine.engine.model}
                        {liveEngine.engine.options.map((item) => ` · ${item.id}=${item.value}`).join("")}
                        {liveEngine.source === "live" ? " · 历史模式未知" : ""}
                      </p>
                    ) : (
                      <p className="text-sm text-muted-foreground">历史会话未记录主控</p>
                    )}
                    {!link?.dispatchEngine && preview.stream.id && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          void api<ThreadEngineResult>(`/tasks/${taskId}/streams/${preview.stream.id}/engine`)
                            .then(setLiveEngine)
                            .catch((error) => toast.error(error instanceof Error ? error.message : "核对失败"))
                        }}
                      >
                        只读核对主控
                      </Button>
                    )}
                  </div>
                )}
                {(dispatch || mode === "send") && (
                  <Field label={dispatch ? "本次需求（可选，留空按卡片执行）" : "本次需求（续发消息）"}
                    className="text-sm text-foreground">
                    <Textarea
                      value={note}
                      disabled={busy}
                      onChange={(event) => setMessage(event.target.value)}
                      placeholder="说明要做什么、限制和验收要求…"
                    />
                  </Field>
                )}
                {dispatch && (
                  <div className="flex flex-col gap-2">
                    <label className="flex items-center gap-2">
                      <Checkbox checked={isolated} disabled={busy} onCheckedChange={setWorktree} />
                      使用独立工作树
                    </label>
                    {isolated ? (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="新分支名（可选）">
                          <Input size="sm" value={requestedBranch} placeholder="自动生成 remy/派发编号" disabled={busy}
                            onChange={(event) => setBranch(event.target.value)} />
                        </Field>
                        <Field label="工作树起点（分支、标签或提交号）">
                          <Input size="sm" value={start} disabled={busy} onChange={(event) => setBaseRef(event.target.value)} />
                        </Field>
                      </div>
                    ) : (
                      <Alert variant="info" role="status">
                        <AlertDescription>将在原项目目录直接执行，可能修改当前工作区的文件。</AlertDescription>
                      </Alert>
                    )}
                  </div>
                )}
              </section>
            )}
          {handoff && <HandoffDetails preview={handoff} />}
        </div>
        {action.error && (
          <div className="max-h-[20dvh] shrink-0 overflow-y-auto overscroll-contain wrap-anywhere">
            <Alert variant={registration ? "info" : "destructive"} role="status">
              <AlertDescription>
                {registration ? `此目录尚未注册到 T3。确认注册并派发到 ${registration} 吗？` : action.error.message}
              </AlertDescription>
            </Alert>
          </div>
        )}
        <DialogFooter>
          <div className="flex min-w-0 flex-wrap justify-end gap-2">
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
                <Button type="submit" form="t3-project-settings" size="sm" disabled={busy || !projectValid}>保存并核对</Button>
              ) : conflict && !registration ? (
                <Button type="button" size="sm" disabled={busy} onClick={reload}>刷新预览</Button>
              ) : (
                <>
                  {config && (mode === "dispatch" || mode === "configure") && (
                    <Button type="button" size="sm" variant="outline" disabled={busy}
                      onClick={() => {
                        action.reset()
                        setEditing(true)
                      }}>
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
                      className="remy-key-btn max-w-full"
                      title={submitLabel}
                      disabled={busy || reviewing || (mode === "send" && !note.trim()) || (dispatch && !engineValid)}
                      onClick={(event) => {
                        // A double click can arrive before the mutation publishes its pending state.
                        if (event.detail > 1) return
                        action.mutate(registration ? { registerProject: registration } : "submit")
                      }}
                    >
                      <span className="truncate">{action.isPending ? "处理中…" : submitLabel}</span>
                    </Button>
                  )}
                </>
              )
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
