import { useState } from "react"
import { CircleCheck, TriangleAlert } from "lucide-react"
import { cn } from "cn"
import { kindNames, type MdDraft, type NodeKind } from "@remy/shared"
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

function convertedSummary(links: MdDraft["links"]) {
  const counts = new Map<NodeKind, number>()
  for (const l of links) counts.set(l.nodeKind, (counts.get(l.nodeKind) ?? 0) + 1)
  return [...counts].map(([k, n]) => n + " 个" + kindNames[k]).join("、")
}

function ConvertedBanner({ draft }: { draft: MdDraft }) {
  const wb = useWorkbench()
  if (!draft.links.length) return null
  return (
    <Alert variant="success">
      <CircleCheck />
      <AlertTitle>已转换为 {convertedSummary(draft.links)}</AlertTitle>
      <AlertDescription className="flex flex-wrap gap-1 pt-1">
        {draft.links.map((l) => (
          <Button
            key={l.id}
            type="button"
            size="xs"
            variant="outline"
            disabled={!l.exists || l.archived}
            title={!l.exists ? "节点已移除" : l.archived ? "节点已归档" : undefined}
            className="max-w-48"
            onClick={() =>
              l.nodeKind === "task"
                ? wb.openInKitchen({ taskId: l.id, projectId: draft.projectId })
                : wb.locateOnCanvas({ id: l.id, projectId: draft.projectId })
            }
          >
            <span className="truncate">{l.title}</span>
          </Button>
        ))}
      </AlertDescription>
    </Alert>
  )
}

export function DraftEditor({ draft }: { draft: MdDraft }) {
  const store = useScratchpad()
  const [mode, setMode] = useState<EditorMode>("write")
  const body = store.view(draft.id) ?? draft
  const conflict = store.state(draft.id) === "conflict"
  const editor = (
    <Textarea
      aria-label="草稿正文"
      value={body.bodyMd}
      placeholder={"# 标题\n\n## 第一个议题\n- [ ] 待办事项"}
      spellCheck={false}
      className="min-h-0 flex-1 resize-none font-mono text-sm [field-sizing:fixed]"
      onChange={(e) => store.edit(draft.id, { bodyMd: e.target.value })}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault()
          void store.flush(draft.id)
        }
      }}
    />
  )
  const preview = (
    <ScrollArea className="min-h-0 flex-1">
      <div className="px-1 text-sm">
        <MarkdownPreview text={body.bodyMd || "_还没有内容_"} />
      </div>
    </ScrollArea>
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex items-center gap-2">
        <KindTile kind="note" />
        <Input
          aria-label="草稿标题"
          value={body.title}
          placeholder="草稿标题"
          className="min-w-0 flex-1 font-medium"
          onChange={(e) => store.edit(draft.id, { title: e.target.value })}
        />
        <ModeToggle iconOnly mode={mode} setMode={setMode} />
      </div>
      {conflict && (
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
      <ConvertedBanner draft={draft} />
      <div
        className={cn(
          "flex min-h-0 flex-1 gap-3",
          mode === "split" ? "flex-row" : "flex-col",
        )}
      >
        {mode !== "preview" && editor}
        {mode !== "write" && preview}
      </div>
    </div>
  )
}
