import { useState, type ReactNode } from "react"
import { CloudCheck, CloudOff, CloudUpload, TriangleAlert } from "lucide-react"
import { cn } from "cn"
import type { MdDraft } from "@remy/shared"
import { act } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { MarkdownPreview } from "@/components/markdown"
import { useWorkbench } from "@/app/workbench-state"
import { KindTile } from "@/components/node-meta"
import { ModeToggle, type EditorMode } from "@/features/inspector/body-editor"
import { useScratchpad } from "./use-scratchpad"

export function DraftEditor({ draft, recovery, leading, trailing, footer }: {
  draft: MdDraft
  recovery?: MdDraft
  leading?: ReactNode
  trailing?: ReactNode
  footer?: ReactNode
}) {
  const wb = useWorkbench()
  const store = useScratchpad()
  const [mode, setMode] = useState<EditorMode>("write")
  const body = store.view(draft.id) ?? draft
  const state = store.state(draft.id)
  const needsTitle = !body.title.trim()
  const feedback = needsTitle ? "请填写标题" : {
    dirty: "待同步",
    saving: "同步中",
    saved: "已同步",
    offline: "离线保存",
    error: "同步失败",
    conflict: "",
    missing: "",
  }[state]
  const StatusIcon = needsTitle || state === "error" ? TriangleAlert
    : state === "offline" ? CloudOff : state === "saved" ? CloudCheck : CloudUpload
  const editor = (
    <Textarea
      aria-label="草稿正文"
      value={body.bodyMd}
      placeholder={"# 标题\n\n## 第一个议题\n- [ ] 待办事项"}
      spellCheck={false}
      className="notebook-writing min-h-0 min-w-0 flex-1 resize-none border-transparent font-mono focus-visible:ring-ring/20 dark:bg-transparent [field-sizing:fixed]"
      onChange={(e) => store.edit(draft.id, { bodyMd: e.target.value })}
    />
  )
  const preview = (
    <ScrollArea className={cn("min-h-0 min-w-0 flex-1", mode === "split" && "border-t @lg:border-t-0 @lg:border-l")}>
      <div className="p-2.5 text-sm">
        <MarkdownPreview text={body.bodyMd || "_还没有内容_"} />
      </div>
    </ScrollArea>
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault()
          void store.flush(draft.id)
        }
      }}>
      <div className="flex shrink-0 items-center gap-2">
        {leading}
        <span className="hidden @md:inline-flex"><KindTile kind="note" /></span>
        <Input
          aria-label="草稿标题"
          aria-invalid={needsTitle}
          variant="ghost"
          value={body.title}
          placeholder="草稿标题"
          className="min-w-0 flex-1 font-semibold"
          onChange={(e) => store.edit(draft.id, { title: e.target.value })}
        />
        <span role="status" className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title={feedback}>
          {feedback && (
            <>
              <StatusIcon className="size-3.5" aria-hidden />
              <span className={cn(!needsTitle && state !== "error" && "@max-md:sr-only")}>{feedback}</span>
            </>
          )}
        </span>
        {state === "error" && !needsTitle && (
          <Button type="button" size="xs" variant="outline" onClick={() => void store.flush(draft.id)}>
            重试
          </Button>
        )}
        <ModeToggle iconOnly mode={mode} setMode={setMode} />
        {trailing}
      </div>
      {recovery && (
        <Alert variant="warning">
          <TriangleAlert />
          <AlertTitle>发现未同步草稿正文</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            「{recovery.title}」已在另一处转换。恢复会用本机保留的标题和正文替换当前页内容。
            <span className="flex gap-1">
              <Button type="button" size="xs" onClick={() => store.finishRecovery(recovery, draft)}>
                恢复到当前页
              </Button>
              <Button type="button" size="xs" variant="outline" onClick={() => store.finishRecovery(recovery)}>
                忽略
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      )}
      {state === "missing" && (
        <Alert variant="warning">
          <TriangleAlert />
          <AlertTitle>原草稿已删除，本机仍保留正文</AlertTitle>
          <AlertDescription>
            <Button
              type="button"
              size="xs"
              onClick={() =>
                void act(async () => {
                  const projectId = wb.projects.find((p) => p.id === draft.projectId)?.id ?? null
                  await store.recover(draft.id, projectId)
                })
              }
            >
              另存为新草稿
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {state === "conflict" && (
        <Alert variant="warning">
          <TriangleAlert />
          <AlertTitle>服务器上有更新的版本</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2 text-foreground">
            本机内容已保留，选择保留哪一份。
            <span className="flex gap-1">
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void act(() => store.resolve(draft.id, "server"))}
              >
                载入服务器版本
              </Button>
              <Button
                type="button"
                size="xs"
                onClick={() => void act(() => store.resolve(draft.id, "local"))}
              >
                用本机覆盖
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      )}
      <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col gap-3", mode === "split" && "@lg:flex-row")}>
        {mode !== "preview" && editor}
        {mode !== "write" && preview}
      </div>
      {footer}
    </div>
  )
}
