import { useEffect, useState, useSyncExternalStore } from "react"
import { Columns2, Eye, PenLine, TriangleAlert } from "lucide-react"
import type { Detail, WorkNode } from "@remy/shared"
import { act, api, refresh, write } from "@/lib/api"
import { drafts, draftVersion, subscribeToDrafts } from "@/lib/drafts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { MarkdownPreview } from "@/components/markdown"
import { Field, OptionSelect, type Option } from "@/components/common"
import { modKey } from "@/app/use-hotkeys"

export type EditorMode = "write" | "preview" | "split"
const levels: Option[] = ["未标记", "低", "中", "高"].map((v, i) => [
  String(i),
  v,
])

export function ModeToggle({
  mode,
  setMode,
  iconOnly,
}: {
  mode: EditorMode
  setMode: (m: EditorMode) => void
  iconOnly?: boolean
}) {
  const text = (label: string) => (iconOnly ? null : label)
  return (
    <ToggleGroup
      aria-label="编辑模式"
      size="sm"
      variant="outline"
      spacing={0}
      value={[mode]}
      onValueChange={(v) => {
        if (v[0]) setMode(v[0] as EditorMode)
      }}
    >
      <ToggleGroupItem value="write" aria-label="写作">
        <PenLine />
        {text("写作")}
      </ToggleGroupItem>
      <ToggleGroupItem value="preview" aria-label="预览">
        <Eye />
        {text("预览")}
      </ToggleGroupItem>
      <ToggleGroupItem value="split" aria-label="分栏">
        <Columns2 />
        {text("分栏")}
      </ToggleGroupItem>
    </ToggleGroup>
  )
}

export function BodyEditor({ n }: { n: WorkNode }) {
  useSyncExternalStore(subscribeToDrafts, draftVersion)
  const d = drafts.read(n)
  const [mode, setMode] = useState<EditorMode>("write")
  useEffect(() => {
    drafts.receive(n)
  }, [n])
  useEffect(() => {
    const save = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault()
        void drafts.flush(n.id)
      }
    }
    window.addEventListener("keydown", save)
    return () => {
      window.removeEventListener("keydown", save)
      drafts.close(n.id)
    }
  }, [n.id])
  const resolve = (overwrite: boolean) =>
    act(async () => {
      const latest = await api<Detail>("/nodes/" + n.id)
      await drafts.resolve(latest.node, overwrite)
      await refresh()
    })
  const editor = (
    <Textarea
      aria-label="Markdown 正文"
      rows={mode === "split" ? 12 : 9}
      value={d.value.bodyMd}
      placeholder="记录背景、要做的事和验收标准…"
      className="font-mono text-sm"
      onChange={(e) => drafts.edit(n, { bodyMd: e.target.value })}
    />
  )
  const preview = (
    <div className="min-h-32 min-w-0 px-1 text-sm">
      <MarkdownPreview text={d.value.bodyMd || "暂无正文"} />
    </div>
  )
  return (
    <div className="flex flex-col gap-4" onBlur={() => void drafts.flush(n.id)}>
      <Field label="标题">
        <Input
          value={d.value.title}
          onChange={(e) => drafts.edit(n, { title: e.target.value })}
        />
      </Field>
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            Markdown 正文
          </span>
          <ModeToggle mode={mode} setMode={setMode} />
        </div>
        {mode === "write" ? (
          editor
        ) : mode === "preview" ? (
          preview
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {editor}
            {preview}
          </div>
        )}
        {d.conflict ? (
          <Alert variant="warning">
            <TriangleAlert />
            <AlertTitle>另一处已更新正文</AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-2 text-foreground">
              你的草稿已保留。
              <span className="flex gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => resolve(false)}
                >
                  载入最新版
                </Button>
                <Button type="button" size="sm" onClick={() => resolve(true)}>
                  用我的草稿覆盖
                </Button>
              </span>
            </AlertDescription>
          </Alert>
        ) : (
          <span
            className="text-xs text-muted-foreground"
            role="status"
            aria-live="polite"
          >
            {!d.value.title.trim()
              ? "请填写标题"
              : d.pending
                ? "正在保存…"
                : d.value === d.base
                  ? "已保存到本机"
                  : `待保存 · ${modKey()} S`}
          </span>
        )}
      </div>
      <div className="grid grid-cols-[1fr_1fr_1.4fr] gap-2">
        {(["importance", "urgency"] as const).map((key, i) => (
          <Field key={key} label={i ? "紧急度" : "重要度"}>
            <OptionSelect
              label={i ? "紧急度" : "重要度"}
              size="default"
              className="w-full"
              value={String(n[key])}
              options={levels}
              onValueChange={(v) =>
                void act(() =>
                  write("/nodes/" + n.id, "PATCH", { [key]: Number(v) }),
                )
              }
            />
          </Field>
        ))}
        <Field label="目标版本">
          <Input
            key={n.id + (n.targetVersion ?? "")}
            defaultValue={n.targetVersion ?? ""}
            placeholder="例如 v0.5"
            onBlur={(e) => {
              const targetVersion = e.target.value.trim() || null
              if (targetVersion !== n.targetVersion)
                void act(() =>
                  write("/nodes/" + n.id, "PATCH", { targetVersion }),
                )
            }}
          />
        </Field>
      </div>
    </div>
  )
}
