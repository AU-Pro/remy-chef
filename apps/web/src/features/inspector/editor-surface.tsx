import { memo, useCallback, useDeferredValue, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Columns2, Eye, Maximize2, PenLine, X } from "lucide-react"
import { kindNames, type NodeKind } from "@remy/shared"
import { modKey } from "@/app/use-hotkeys"
import { useOptionalWorkbench, type NodeLink } from "@/app/workbench-state"
import { MarkdownPreview } from "@/components/markdown"
import { kindIcons } from "@/components/node-meta"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { Body } from "@/lib/drafts"

export type EditorMode = "write" | "preview" | "split"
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
      <ToggleGroupItem value="write" aria-label="写作" title="写作">
        <PenLine />
        {text("写作")}
      </ToggleGroupItem>
      <ToggleGroupItem value="preview" aria-label="预览" title="预览">
        <Eye />
        {text("预览")}
      </ToggleGroupItem>
      <ToggleGroupItem value="split" aria-label="分栏" title="分栏">
        <Columns2 />
        {text("分栏")}
      </ToggleGroupItem>
    </ToggleGroup>
  )
}

type EditorProps = {
  kind: NodeKind
  value: Body
  edit: (field: keyof Body, text: string, composing: boolean) => void
  composing: boolean
  save: () => void
  status: ReactNode
  conflict: ReactNode
  sync: ReactNode
}

type Position = {
  start: number
  end: number
  direction: "forward" | "backward" | "none"
  scroll: number
}

// The canvas switches between a popover and a drawer on resize. The selection
// object lives for that inspector session only. Never cache text here.
type Reading = {
  mode: EditorMode
  title?: Position
  bodyMd?: Position
  preview?: number
  field?: keyof Body
}
const focused = new WeakMap<NodeLink, Reading>()

function scrollRatio(el: HTMLElement) {
  return el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight)
}

function capture(el: HTMLInputElement | HTMLTextAreaElement): Position {
  return {
    start: el.selectionStart ?? 0,
    end: el.selectionEnd ?? 0,
    direction: el.selectionDirection ?? "none",
    scroll: scrollRatio(el),
  }
}

function restore(el: HTMLInputElement | HTMLTextAreaElement, position?: Position) {
  if (!position) return
  el.setSelectionRange(position.start, position.end, position.direction)
  el.scrollTop = position.scroll * (el.scrollHeight - el.clientHeight)
}

const Preview = memo(MarkdownPreview)

export function EditorSurface({ kind, value, edit, composing, save, status, conflict, sync }: EditorProps) {
  const target = useOptionalWorkbench()?.inspect
  const [reading] = useState<Reading>(() => (target && focused.get(target)) ?? { mode: "write" })
  const [mode, setMode] = useState(reading.mode)
  const [surface, setSurface] = useState<"inline" | "focus" | "closing">(
    () => target && focused.has(target) ? "focus" : "inline",
  )
  const expanded = surface !== "inline"
  const title = useRef<HTMLInputElement | HTMLTextAreaElement>(null)
  const body = useRef<HTMLTextAreaElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const previewText = useDeferredValue(value.bodyMd)
  const count = useMemo(() => Array.from(value.bodyMd.replace(/\s/g, "")).length, [value.bodyMd])
  const Icon = kindIcons[kind]

  const remember = useCallback(() => {
    if (title.current) reading.title = capture(title.current)
    if (body.current) reading.bodyMd = capture(body.current)
    if (preview.current) reading.preview = scrollRatio(preview.current)
  }, [reading])
  // Snapshot the outgoing canvas editor before the drawer takes its place.
  useLayoutEffect(() => remember, [remember])

  const focusTarget = useCallback(() => {
    if (reading.field === "title") return title.current
    return body.current ?? preview.current
  }, [reading])

  function toggleFocus() {
    if (composing) return
    remember()
    if (target) {
      if (expanded) focused.delete(target)
      else focused.set(target, reading)
    }
    setSurface(expanded ? "closing" : "focus")
    save()
  }

  // The dialog portal mounts after its owner. Restore only when the actual
  // fields have attached, after both title and body have their final width.
  const attachEditor = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    if (title.current) restore(title.current, reading.title)
    if (body.current) restore(body.current, reading.bodyMd)
    const pane = preview.current
    if (pane) {
      pane.scrollTop = (reading.preview ?? reading.bodyMd?.scroll ?? 0) * (pane.scrollHeight - pane.clientHeight)
    }
    if (!expanded && reading.title && !el.contains(document.activeElement)) {
      focusTarget()?.focus({ preventScroll: true })
    }
  }, [expanded, mode, reading, focusTarget])

  const modes = (
    <ModeToggle mode={mode} setMode={(next) => {
      remember()
      reading.mode = next
      setMode(next)
    }} />
  )
  const fieldProps = (field: keyof Body) => ({
    value: value[field],
    onFocus: () => { reading.field = field },
    onCompositionStart: () => edit(field, value[field], true),
    onCompositionEnd: (e: React.CompositionEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      edit(field, e.currentTarget.value, false),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      edit(field, e.currentTarget.value, composing || (e.nativeEvent as InputEvent).isComposing),
  })
  const titleProps = {
    ...fieldProps("title"),
    "aria-label": "标题",
    placeholder: "标题",
    ref: (el: HTMLTextAreaElement | HTMLInputElement | null) => { title.current = el },
  }

  const editor = (
    <div
      ref={attachEditor}
      className="node-writing flex min-h-0 min-w-0 flex-1 flex-col gap-3"
      data-mode={mode}
      onBlur={(e) => {
        if (!composing && !e.currentTarget.contains(e.relatedTarget)) save()
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || composing || e.defaultPrevented) return
        if (!(e.metaKey || e.ctrlKey) || !e.currentTarget.contains(e.target as Node)) return
        if (e.key.toLowerCase() === "s") {
          e.preventDefault()
          save()
        } else if (e.key === "Enter" && e.shiftKey) {
          e.preventDefault()
          toggleFocus()
        }
      }}
    >
      {expanded ? (
        <>
          <div className="editor-toolbar flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Icon />
              <DialogTitle>专注编辑</DialogTitle>
              <span className="hidden text-xs text-muted-foreground sm:inline">{kindNames[kind]}</span>
            </div>
            <DialogDescription className="sr-only">编辑标题和 Markdown 正文，自动保存。按 Esc 返回详情。</DialogDescription>
            {modes}
            <DialogClose render={<Button type="button" size="icon-sm" variant="ghost" className="justify-self-end" aria-label="退出专注编辑" title="退出专注编辑 (Esc)" />}>
              <X />
            </DialogClose>
          </div>
          <Textarea
            {...titleProps}
            rows={1}
            className="editor-title min-h-0 max-h-[18dvh] shrink-0 resize-none border-transparent text-xl leading-snug font-semibold tracking-tight md:text-2xl dark:bg-transparent"
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing || composing) return
              if (e.shiftKey && (e.metaKey || e.ctrlKey)) return
              e.preventDefault()
              if (!e.shiftKey) (body.current ?? preview.current)?.focus()
            }}
          />
        </>
      ) : (
        <>
          <Input {...titleProps} className="font-semibold text-foreground" />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" size="sm" variant="outline" onClick={toggleFocus}
              aria-haspopup="dialog" aria-keyshortcuts="Control+Shift+Enter Meta+Shift+Enter"
              title={"专注编辑 (" + modKey() + " Shift Enter)"}>
              <Maximize2 />
              专注编辑
            </Button>
            {modes}
          </div>
        </>
      )}
      <div className="editor-panes grid min-h-0 flex-1 auto-rows-fr grid-cols-1 gap-3">
        {mode !== "preview" && (
          <Textarea
            {...fieldProps("bodyMd")}
            ref={body}
            aria-label="Markdown 正文"
            placeholder="记录背景、要做的事和验收标准…"
            className="editor-text min-h-0 resize-none field-sizing-fixed leading-relaxed overscroll-contain"
          />
        )}
        {mode !== "write" && (
          <div ref={preview} tabIndex={0} role="region" aria-label="Markdown 预览"
            className="editor-preview min-h-0 min-w-0 overflow-auto overscroll-contain px-3 py-2 text-sm focus-visible:outline-ring">
            {previewText ? <Preview text={previewText} /> : (
              <Button type="button" variant="ghost" size="sm" onClick={() => {
                reading.mode = "write"
                reading.field = "bodyMd"
                setMode("write")
              }}><PenLine />开始写作</Button>
            )}
          </div>
        )}
      </div>
      {conflict}
      <div className="editor-meta flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="tabular-nums">{count.toLocaleString("zh-CN")} 字</span>
        <span aria-hidden className="size-1 shrink-0 rounded-full bg-muted-foreground/40" />
        {status}
        <div className="ml-auto flex items-center gap-3">
          {expanded && <span className="hidden sm:inline">{modKey()} S 保存</span>}
          {sync}
        </div>
      </div>
    </div>
  )

  return (
    <Dialog open={surface === "focus"} onOpenChange={(open, details) => {
      if (open) return
      if (composing || (details.event as KeyboardEvent).isComposing) details.cancel()
      else toggleFocus()
    }} onOpenChangeComplete={(open) => {
      if (!open) setSurface("inline")
    }}>
      {!expanded && editor}
      <DialogContent className="editor-dialog max-w-[min(94vw,96rem)]!" size="lg"
        showCloseButton={false} initialFocus={focusTarget} finalFocus={false}>
        {expanded && editor}
      </DialogContent>
    </Dialog>
  )
}
