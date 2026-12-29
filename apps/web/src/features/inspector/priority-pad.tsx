import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react"
import { priorityOf } from "@remy/shared"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { importanceLevels, urgencyLevels, urgencyToneClass } from "@/components/signal-row"
import { write } from "@/lib/api"
import { cn } from "cn"

export type Rating = { importance: number; urgency: number }

export function clamp01(value: number) {
  return Math.min(1, Math.max(0, value))
}

export function padLevel(t: number) {
  return Math.min(6, Math.floor(clamp01(t) * 6) + 1)
}

export function padPosition(n: number) {
  return (n - 0.5) / 6
}

export function ratingFromPadPoint(x: number, y: number, box: { left: number; top: number; width: number; height: number }): Rating {
  const tx = box.width ? (x - box.left) / box.width : 0
  const ty = box.height ? (y - box.top) / box.height : 0
  return { urgency: padLevel(tx), importance: padLevel(1 - ty) }
}

export function knobOffset(importance: number, urgency: number) {
  if (importance === 0 && urgency === 0) return { x: 0, y: 1 }
  if (urgency === 0) return { x: 0, y: 1 - padPosition(importance) }
  if (importance === 0) return { x: padPosition(urgency), y: 1 }
  return { x: padPosition(urgency), y: 1 - padPosition(importance) }
}

const quadrants = [
  { key: "p2", label: "P2 · 重要", className: "top-0 left-0 bg-info/8" },
  { key: "p0", label: "P0 · 优先", className: "top-0 right-0 bg-destructive/8" },
  { key: "p3", label: "P3 · 从容", className: "bottom-0 left-0 bg-muted/70" },
  { key: "p1", label: "P1 · 紧急", className: "right-0 bottom-0 bg-warning/10" },
] as const

export function PriorityPad({
  node,
  historyScope,
  value,
  onPreview,
}: {
  node: Rating & { id: string }
  historyScope?: string
  value?: Rating
  onPreview?: (next: Rating | null) => void
}) {
  const pad = useRef<HTMLDivElement>(null)
  const origin = useRef<Rating>({ importance: node.importance, urgency: node.urgency })
  const draft = useRef<Rating | null>(null)
  const dragging = useRef(false)
  const [preview, setPreview] = useState<Rating | null>(null)
  const [saving, setSaving] = useState(false)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = pad.current
    if (!el) return
    const sync = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const shown = preview ?? value ?? node
  const pending = shown.importance === 0 && shown.urgency === 0
  const offset = knobOffset(shown.importance, shown.urgency)
  const priority = priorityOf(shown.importance, shown.urgency)

  const show = (next: Rating | null) => {
    draft.current = next
    setPreview(next)
    onPreview?.(next)
  }

  const commit = async (next: Rating) => {
    if (saving) return
    if (next.importance === node.importance && next.urgency === node.urgency) {
      show(null)
      return
    }
    setSaving(true)
    try {
      await write("/nodes/" + node.id, "PATCH", next, historyScope)
      show(null)
    } catch (error) {
      show(null)
      toast.error(error instanceof Error ? error.message : "保存失败，请重试")
    } finally {
      setSaving(false)
    }
  }

  const restore = () => {
    dragging.current = false
    show(null)
  }

  const readPoint = (event: PointerEvent<HTMLDivElement>) => {
    const box = pad.current?.getBoundingClientRect()
    if (!box) return origin.current
    return ratingFromPadPoint(event.clientX, event.clientY, box)
  }

  useEffect(() => {
    if (!preview) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return
      event.preventDefault()
      restore()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [preview])

  const nudge = (importanceDelta: number, urgencyDelta: number) => {
    const base = draft.current ?? shown
    const next = {
      importance: Math.min(6, Math.max(0, (base.importance || 0) + importanceDelta)),
      urgency: Math.min(6, Math.max(0, (base.urgency || 0) + urgencyDelta)),
    }
    if (base.importance === 0 && importanceDelta > 0) next.importance = 1
    if (base.urgency === 0 && urgencyDelta > 0) next.urgency = 1
    show(next)
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="relative my-1 px-3 py-3">
        <div
          ref={pad}
          role="group"
          tabIndex={0}
          aria-label="拖动调整重要度和紧急度"
          aria-disabled={saving || undefined}
          data-dragging={preview ? "true" : undefined}
          className="relative h-[184px] min-h-[176px] touch-none rounded-lg border bg-card outline-none select-none focus-visible:ring-2 focus-visible:ring-ring min-[380px]:h-[200px]"
          onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
            if (event.button !== 0 || saving) return
            event.currentTarget.setPointerCapture(event.pointerId)
            origin.current = { importance: node.importance, urgency: node.urgency }
            dragging.current = true
            show(readPoint(event))
          }}
          onPointerMove={(event) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId) || !dragging.current) return
            show(readPoint(event))
          }}
          onPointerUp={(event) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId) || !dragging.current) return
            const next = readPoint(event)
            dragging.current = false
            void commit(next)
          }}
          onPointerCancel={restore}
          onLostPointerCapture={() => {
            if (dragging.current) restore()
          }}
          onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
            if (saving) return
            const map: Record<string, [number, number]> = {
              ArrowUp: [1, 0], ArrowDown: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1],
            }
            const delta = map[event.key]
            if (!delta) return
            event.preventDefault()
            nudge(delta[0], delta[1])
          }}
          onKeyUp={(event) => {
            if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return
            if (draft.current) void commit(draft.current)
          }}
          onBlur={() => {
            if (draft.current && !dragging.current) void commit(draft.current)
          }}
        >
          <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
            {quadrants.map((item) => (
              <span key={item.key} className={cn("absolute h-1/2 w-1/2", item.className)}>
                <span className="absolute top-1/3 left-1/2 -translate-1/2 text-xs whitespace-nowrap text-muted-foreground">{item.label}</span>
              </span>
            ))}
            <span className="absolute inset-y-0 left-1/2 w-px bg-border" />
            <span className="absolute inset-x-0 top-1/2 h-px bg-border" />
            {[1, 2, 3, 4, 5, 6].map((level) => (
              <span key={"x" + level} className="absolute bottom-1 text-xs tabular-nums text-muted-foreground"
                style={{ left: padPosition(level) * 100 + "%", transform: "translateX(-50%)" }}>
                {level}
              </span>
            ))}
            {[1, 2, 3, 4, 5, 6].map((level) => (
              <span key={"y" + level} className="absolute left-1 text-xs tabular-nums text-muted-foreground"
                style={{ top: (1 - padPosition(level)) * 100 + "%", transform: "translateY(-50%)" }}>
                {level}
              </span>
            ))}
          </div>
          <span
            className={cn(
              "pointer-events-none absolute top-0 left-0 grid size-5 place-items-center rounded-full border border-background bg-foreground text-xs font-semibold text-background shadow-sm",
              "motion-reduce:transition-none",
              preview ? "transition-none" : "transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
              (shown.importance === 0 || shown.urgency === 0) && "ring-2 ring-ring/50",
            )}
            style={{
              transform: `translate(${offset.x * size.w - 10}px, ${offset.y * size.h - 10}px)`,
            }}
          >
            {shown.importance === 6 && shown.urgency === 6 ? "S" : ""}
          </span>
          {preview && (
            <>
              <span className="pointer-events-none absolute inset-y-0 w-px bg-foreground/25" style={{ left: offset.x * 100 + "%" }} />
              <span className="pointer-events-none absolute inset-x-0 h-px bg-foreground/25" style={{ top: offset.y * 100 + "%" }} />
            </>
          )}
        </div>
        <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>重要度 {importanceLevels[shown.importance]}</span>
          <span className="tabular-nums">{priority ?? "待定"}</span>
          <span className="inline-flex items-center gap-1">
            <span className={cn("size-2 rounded-full", urgencyToneClass(shown.urgency))} />
            紧急度 {urgencyLevels[shown.urgency]}
          </span>
        </div>
      </div>
      <div className="flex items-center">
        <Button
          type="button"
          size="sm"
          variant={pending ? "secondary" : "outline"}
          aria-pressed={pending}
          disabled={saving}
          onClick={() => void commit({ importance: 0, urgency: 0 })}
        >
          待定
        </Button>
      </div>
    </div>
  )
}
