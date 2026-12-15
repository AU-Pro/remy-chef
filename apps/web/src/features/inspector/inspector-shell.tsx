import { useLayoutEffect } from "react"
import { useOptionalWorkbench } from "@/app/workbench-state"
import { canvasPath } from "@/lib/use-canvas"
import { motion, useIsPresent, useReducedMotion } from "motion/react"
import { X } from "lucide-react"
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

export function Inspector(props: InspectorProps) {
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
    </motion.aside>
  )
}
