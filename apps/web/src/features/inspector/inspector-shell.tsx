import { useLayoutEffect, useRef } from "react"
import { PANEL, useOptionalWorkbench } from "@/app/workbench-state"
import { canvasPath } from "@/lib/use-canvas"
import { motion, useIsPresent, useReducedMotion } from "motion/react"
import { GripVertical, MoveDiagonal2, X } from "lucide-react"
import { kindNames, type Detail, type Process } from "@remy/shared"
import { ApiFailure, client, useResource } from "@/lib/api"
import { Frame, FramePanel } from "@/components/reui/frame"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import { PopoverHeader, PopoverTitle } from "@/components/ui/popover"
import { BrandButton, Failure, Loading, relativeTime } from "@/components/common"
import { StageBadge } from "@/components/node-meta"
import { reveal } from "@/app/motion"
import { BodyEditor } from "./body-editor"
import { DetailRail } from "./detail-rail"
import { OpenThread } from "./execution"
import { noop, type InspectorProps } from "./inspector-parts"

type DetailProps = InspectorProps & { popover?: boolean }

export function DetailCore(props: DetailProps) {
  return (
    <Frame variant="ghost" spacing="sm" className="min-h-0 flex-1 text-sm">
      <DetailPanel {...props} />
    </Frame>
  )
}

function DetailPanel({ popover, ...props }: DetailProps) {
  const p = { close: noop, open: noop, ...props }
  const q = useResource<Detail | Process>(p.task ? "/tasks/" + p.id + "/process" : "/nodes/" + p.id)
  const d = q.data
  const n = d?.node
  const wb = useOptionalWorkbench()
  const present = useIsPresent()
  const missing = popover && (!!n?.archivedAt || (q.error instanceof ApiFailure && q.error.status === 404))
  const closeInspector = wb?.closeInspector
  const space = wb?.space
  useLayoutEffect(() => {
    if (!missing || !closeInspector || space === undefined) return
    closeInspector(p.id)
    void client.invalidateQueries({ queryKey: [canvasPath(space)], exact: true })
  }, [missing, p.id, space, closeInspector])
  if (missing) return null
  const Header = popover ? PopoverHeader : "div"
  const name = p.task ? "Task 详情" : "节点详情"
  return (
    <FramePanel className="flex min-h-0 flex-1 flex-col gap-3 overflow-visible">
      <Header className="flex shrink-0 flex-row flex-wrap items-center gap-1 text-sm">
        {popover && <PopoverTitle className="sr-only">{name}</PopoverTitle>}
        {p.brand && <BrandButton onClick={p.brand} />}
        {n && (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <span className="font-semibold tracking-tight">{kindNames[n.nodeKind]}</span>
            {n.stage && <StageBadge stage={n.stage} />}
            {n.status === "snoozed" && <Badge variant="warning-light">已冻结</Badge>}
            {n.status === "merged" && <Badge variant="info-light">已汇聚</Badge>}
            {n.status === "completed" && !n.stage && <Badge variant="success-light">已完结</Badge>}
            {n.t3Status && <span className="text-xs text-muted-foreground">{n.t3Status}</span>}
            <OpenThread href={n.t3DeepLink} />
            {"children" in d && n.nodeKind === "requirement" && (
              <span className="text-xs tabular-nums">
                子 Task {d.children.filter((c) => c.stage === "completed").length}/{d.children.length}
              </span>
            )}
            <time className="hidden text-xs whitespace-nowrap text-muted-foreground md:inline" dateTime={n.updatedAt}>
              更新于 {relativeTime(n.updatedAt)}
            </time>
          </div>
        )}
        {d && <DetailRail key={d.node.id} d={d} p={p} />}
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="ml-auto"
          aria-label="关闭详情"
          onClick={p.close}
        >
          <X />
        </Button>
      </Header>
      {q.error ? (
        <Failure error={q.error} retry={q.refetch} />
      ) : n ? (
        present && <BodyEditor key={n.id} n={n} />
      ) : (
        <Loading label="正在打开详情" />
      )}
    </FramePanel>
  )
}

export function InspectorResize({
  width, height, maxWidth, maxHeight, resize,
}: {
  width: number
  height?: number
  maxWidth: number
  maxHeight?: number
  resize: (width: number, height: number) => void
}) {
  const drag = useRef<{ x: number; y: number; direction: number } | null>(null)
  const label = height ? "调整详情大小" : "调整详情宽度"
  const direction = (handle: HTMLElement) => handle.parentElement?.dataset.side === "right" ? 1 : -1
  function adjust(nextWidth: number, nextHeight: number) {
    const minimum = PANEL.inspector.minSize
    resize(
      Math.min(maxWidth, Math.max(minimum, nextWidth)),
      maxHeight ? Math.min(maxHeight, Math.max(minimum, nextHeight)) : 0,
    )
  }
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuenow={Math.round(width)}
      aria-valuemin={PANEL.inspector.minSize}
      aria-valuemax={Math.round(maxWidth)}
      aria-valuetext={height ? Math.round(width) + " × " + Math.round(height) : undefined}
      title={label + "（拖动或使用方向键）"}
      className="inspector-resize absolute flex touch-none items-center justify-center text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        const sign = direction(event.currentTarget)
        drag.current = { x: event.clientX - sign * width, y: event.clientY - (height ?? 0), direction: sign }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        const start = drag.current
        if (start) adjust((event.clientX - start.x) * start.direction, event.clientY - start.y)
      }}
      onLostPointerCapture={() => { drag.current = null }}
      onKeyDown={(event) => {
        const dx = event.key === "ArrowRight" ? 10 : event.key === "ArrowLeft" ? -10 : 0
        const dy = event.key === "ArrowDown" ? 10 : event.key === "ArrowUp" ? -10 : 0
        if (!dx && !(height && dy)) return
        event.preventDefault()
        adjust(width + dx * direction(event.currentTarget), (height ?? 0) + dy)
      }}
    >
      {height ? <MoveDiagonal2 className="size-4" aria-hidden /> : <GripVertical className="size-4" aria-hidden />}
    </div>
  )
}

export function Inspector({ maxWidth, ...props }: InspectorProps & { maxWidth?: number }) {
  const wb = useOptionalWorkbench()
  const reduced = useReducedMotion()
  return (
    <motion.aside
      {...wb?.historySurface("view")}
      aria-label={props.task ? "Task 详情" : "节点详情"}
      className="inspector absolute top-(--panel-top) right-3 bottom-3 z-20 flex w-(--inspector-width) max-w-(--panel-max-width) flex-col"
      {...reveal(reduced, { x: 8 })}
    >
      <div className="inspector-frame flex min-h-0 flex-1 flex-col">
        <DetailCore {...props} />
      </div>
      {wb && maxWidth !== undefined && maxWidth > PANEL.inspector.minSize && (
        <InspectorResize width={Math.min(maxWidth, wb.inspectorWidth)} maxWidth={maxWidth}
          resize={(width) => wb.setInspectorWidth(width)} />
      )}
    </motion.aside>
  )
}
