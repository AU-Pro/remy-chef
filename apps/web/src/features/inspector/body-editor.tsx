import { useEffect, useState, useSyncExternalStore } from "react"
import { TriangleAlert } from "lucide-react"
import type { Detail, WorkNode } from "@remy/shared"
import { act, api, refresh } from "@/lib/api"
import {
  cancelDraftFlush, drafts, draftVersion, scheduleDraftFlush, setNodeComposing, subscribeToDrafts, type Body,
} from "@/lib/drafts"
import { isNodeUploading, mediaVersion, subscribeMedia } from "@/lib/media"
import { Button } from "@/components/ui/button"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { modKey } from "@/app/use-hotkeys"
import { CardIconPicker } from "@/components/icon-picker"
import { EditorSurface } from "./editor-surface"
import { TaskLaunch } from "./task-launch"

export { ModeToggle, type EditorMode } from "./editor-surface"

export function BodyEditor({ n }: { n: WorkNode }) {
  useSyncExternalStore(subscribeToDrafts, draftVersion)
  useSyncExternalStore(subscribeMedia, mediaVersion)
  const d = drafts.read(n)
  // A refresh can replace a clean draft. Only our own in-flight save advances
  // the revision on the original draft while the IME still owns the text.
  const [composition, setComposition] = useState<{ draft: typeof d; value: Body } | null>(null)
  const value = composition?.value ?? d.value
  const valid = !!value.title.trim()

  useEffect(() => {
    drafts.receive(n)
  }, [n])
  useEffect(() => () => {
    setNodeComposing(n.id, false)
    cancelDraftFlush(n.id)
    drafts.close(n.id)
  }, [n.id])

  function save() {
    cancelDraftFlush(n.id)
    void drafts.flush(n.id)
  }

  function edit(field: keyof Body, text: string, composing: boolean) {
    const draft = composition?.draft ?? d
    if (composing) {
      setNodeComposing(n.id, true)
      setComposition({ draft, value: { ...draft.value, [field]: text } })
      return
    }
    setNodeComposing(n.id, false)
    setComposition(null)
    if (field === "title") text = text.replace(/[\r\n]+/g, " ")
    if (draft.value[field] === text) return
    drafts.edit(n, { [field]: text }, draft)
    scheduleDraftFlush(n.id)
  }

  const resolve = (overwrite: boolean) =>
    act(async () => {
      const latest = await api<Detail>("/nodes/" + n.id)
      await drafts.resolve(latest.node, overwrite)
      await refresh()
    })

  const uploading = isNodeUploading(n.id)
  const status = !valid ? "请填写标题"
    : uploading ? "正在上传图片…"
    : d.pending ? "正在保存…"
    : d.failed ? "保存失败"
    : composition || d.value !== d.base ? "待保存"
    : "已保存"

  return (
    <EditorSurface
      nodeId={n.id}
      titleIcon={<CardIconPicker node={n} />}
      projectId={n.projectId}
      kind={n.nodeKind}
      value={value}
      references={n.nodeKind === "requirement" ? {
        images: d.value.images !== d.base.images || d.revision !== n.bodyRevision ? d.value.images ?? [] : n.images ?? [],
        change: (images) => {
          drafts.edit(n, { images }, d)
          scheduleDraftFlush(n.id)
        },
      } : undefined}
      edit={edit}
      save={save}
      composing={!!composition}
      sync={n.nodeKind === "task" && n.status !== "completed" && (
        <TaskLaunch taskId={n.id} title={value.title} label="同步到 T3" disabled={!valid || !!composition || d.conflict || uploading} />
      )}
      status={
        <span role="status" className="flex items-center gap-1" title={modKey() + " S 保存"}>
          {d.conflict && valid ? "草稿有冲突" : status}
          {d.failed && valid && !d.conflict && (
            <Button type="button" size="xs" variant="outline" onClick={save}>重试</Button>
          )}
        </span>
      }
      conflict={d.conflict && (
        <Alert variant="warning">
          <TriangleAlert />
          <AlertTitle>另一处已更新正文</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-2 text-foreground">
            你的草稿已保留。
            <Button type="button" size="sm" variant="outline" onClick={() => resolve(false)}>
              载入最新版
            </Button>
            <Button type="button" size="sm" disabled={!valid} onClick={() => resolve(true)}>
              用我的草稿覆盖
            </Button>
          </AlertDescription>
        </Alert>
      )}
    />
  )
}
