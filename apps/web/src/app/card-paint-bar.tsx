import { X } from "lucide-react"
import { cardColorLabel, cardSurfaceStyle } from "@/components/card-colors"
import { PaintBrushIcon } from "@/components/scenes/rubber-hose-icons"
import { Button } from "@/components/ui/button"
import { exitBrush, usePaintState } from "./use-card-paint"
import { useWorkbench } from "./workbench-state"

export function CardPaintBar({ inset = false, inline = false }: { inset?: boolean; inline?: boolean }) {
  const { brush } = usePaintState()
  const wb = useWorkbench()
  if (!brush) return null
  const project = brush.sourceProjectId ? wb.projectMap.get(brush.sourceProjectId) : null
  return (
    <div
      role="status"
      aria-live="polite"
      data-paint-bar=""
      className={inset
        ? "flex min-w-0 items-center gap-2 rounded-lg border bg-popover px-2 py-1.5 text-xs shadow-sm"
        : inline
          ? "pointer-events-auto mx-auto flex w-fit max-w-[min(36rem,100%)] items-center gap-2 rounded-lg border bg-popover px-2 py-1.5 text-xs shadow-sm"
          : "pointer-events-auto absolute top-[74px] right-(--inset-r) left-(--inset-l) z-30 mx-auto flex w-fit max-w-[min(36rem,100%)] items-center gap-2 rounded-lg border bg-popover px-2 py-1.5 text-xs shadow-sm"}
    >
      <span
        aria-hidden
        className="relative isolate size-6 shrink-0 overflow-hidden rounded-md"
        data-signal-card=""
        data-card-wash={brush.scheme.cardWash ?? undefined}
        style={cardSurfaceStyle({
          cardColor: brush.scheme.cardColor,
          cardWash: brush.scheme.cardWash,
          projectId: brush.sourceProjectId,
        }, project)}
      >
        <span className="signal-paint pointer-events-none absolute inset-0 rounded-[inherit] border border-transparent" />
      </span>
      <PaintBrushIcon className="size-3.5" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-foreground">{brush.sourceTitle}</p>
        <p className="truncate text-muted-foreground">
          {brush.scheme.cardColor == null ? "跟随目标项目" : cardColorLabel(brush.scheme.cardColor)}
          {" · 点击应用 / Shift 连刷 / Esc 退出"}
        </p>
      </div>
      <Button type="button" size="icon-xs" variant="ghost" aria-label="退出格式刷" onClick={() => exitBrush()}>
        <X aria-hidden />
      </Button>
    </div>
  )
}
