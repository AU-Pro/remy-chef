import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { TriangleAlert } from "lucide-react"
import type { Detail, WorkNode } from "@remy/shared"
import { act, api, refresh } from "@/lib/api"
import { drafts, draftVersion, subscribeToDrafts, type Body } from "@/lib/drafts"
import { Button } from "@/components/ui/button"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { modKey } from "@/app/use-hotkeys"
import { EditorSurface } from "./editor-surface"
import { TaskLaunch } from "./task-launch"

export { ModeToggle, type EditorMode } from "./editor-surface"

export function BodyEditor({ n }: { n: WorkNode }) {
  useSyncExternalStore(subscribeToDrafts, draftVersion)
  const d = drafts.read(n)
  const timer = useRef<number>(undefined)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  // A refresh can replace a clean draft. Only our own in-flight save advances
  // the revision on the original draft while the IME still owns the text.
  const [composition, setComposition] = useState<{ draft: typeof d; value: Body } | null>(null)
  const value = composition?.value ?? d.value
  const valid = !!value.title.trim()

  useEffect(() => {
    drafts.receive(n)
  }, [n])
  useEffect(() => () => {
    window.clearTimeout(timer.current)
    drafts.close(n.id)
  }, [n.id])

  async function save() {
    window.clearTimeout(timer.current)
    const draft = drafts.entries.get(n.id)
    if (!draft || draft.conflict || draft.value === draft.base || !draft.value.title.trim()) return
    setSaving(true)
    setFailed(false)
    await drafts.flush(n.id)
    setSaving(false)
    setFailed(!draft.conflict && draft.value !== draft.base && !!draft.value.title.trim())
  }

  function edit(field: keyof Body, text: string, composing: boolean) {
    const draft = composition?.draft ?? d
    if (composing) {
      setComposition({ draft, value: { ...draft.value, [field]: text } })
      return
    }
    setComposition(null)
    if (field === "title") text = text.replace(/[\r\n]+/g, " ")
    if (draft.value[field] === text) return
    drafts.edit(n, { [field]: text }, draft)
    setFailed(false)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(save, 800)
  }

  const resolve = (overwrite: boolean) =>
    act(async () => {
      const latest = await api<Detail>("/nodes/" + n.id)
      await drafts.resolve(latest.node, overwrite)
      await refresh()
    })

  const status = !valid ? "请填写标题"
    : saving || d.pending ? "正在保存…"
    : failed ? "保存失败"
    : composition || d.value !== d.base ? "待保存"
    : "已保存"

  return (
    <EditorSurface
      kind={n.nodeKind}
      value={value}
      edit={edit}
      save={save}
      composing={!!composition}
      sync={n.nodeKind === "task" && n.status !== "completed" && (
        <TaskLaunch taskId={n.id} title={value.title} label="同步到 T3" disabled={!valid || !!composition || d.conflict} />
      )}
      status={
        <span role="status" className="flex items-center gap-1" title={modKey() + " S 保存"}>
          {d.conflict && valid ? "草稿有冲突" : status}
          {failed && valid && !d.conflict && (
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
