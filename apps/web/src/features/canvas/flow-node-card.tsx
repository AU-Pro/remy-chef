import { CARD } from "@/lib/geometry"
import { createContext, useContext } from "react"
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react"
import { useStore } from "@xyflow/react"
import { cn } from "cn"
import { stages, stageNames, type WorkNode } from "@remy/shared"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/reui/badge"
import { summary } from "@/components/node-meta"
import { CardActions } from "@/features/inspector/card-actions"
import { signalCardStyle, SignalRow } from "@/components/signal-row"
import { CardPaintTarget } from "@/components/card-paint-target"
import { useWorkbench } from "@/app/workbench-state"

export { CARD }

function StatusBadge({ n }: { n: WorkNode }) {
  if (n.status === "snoozed") return <Badge variant="info-light">已冻结</Badge>
  if (n.downstreamStage)
    return <Badge variant="info-light">下游 · {stageNames[n.downstreamStage]}</Badge>
  if (n.status === "merged") return <Badge variant="primary-light">已汇聚</Badge>
  if (n.status === "completed" && n.nodeKind !== "task")
    return <Badge variant="success-light">已完结</Badge>
  return null
}

export type CanvasActions = {
  plopping: Set<string>
  finishPlop: (id: string) => void
  editingId?: string
  edit: (n: WorkNode, trigger?: HTMLElement | null) => void
  kitchen: (n: WorkNode) => void
}
export const CanvasActionsContext = createContext<CanvasActions>({
  plopping: new Set(),
  finishPlop: () => {},
  edit: () => {},
  kitchen: () => {},
})

export type TileData = {
  n: WorkNode
  executing?: boolean
  progress?: { total: number; completed: number; ratio: number }
}
export type TileNode = Node<TileData, "tile">

function canvasMeta(n: WorkNode, progress?: TileData["progress"]) {
  const text = summary(n.bodyMd)
  if (n.nodeKind === "idea" || n.nodeKind === "proposal")
    return text || (n.status === "snoozed" ? "已冻结" : n.downstreamStage ? "下游 " + stageNames[n.downstreamStage] : "待推进")
  if (n.nodeKind === "requirement")
    return `${progress?.completed ?? 0}/${progress?.total ?? 0} 子 Task`
  if (n.nodeKind === "task")
    return [n.stage ? stageNames[n.stage] : null, n.stage ? `${stages.indexOf(n.stage) + 1}/${stages.length}` : null, n.roundNo && n.roundNo > 1 ? `第 ${n.roundNo} 轮` : null]
      .filter(Boolean)
      .join(" · ")
  return text
}

export function FlowNodeCard({ data, selected, dragging }: NodeProps<TileNode>) {
  const { n, progress } = data
  const actions = useContext(CanvasActionsContext)
  const { highlight, projectMap } = useWorkbench()
  const lod = useStore((state) => state.transform[2] < 0.6)
  const lit = highlight?.id === n.id
  const project = n.projectId ? projectMap.get(n.projectId) : undefined
  return (
    <>
      {[Position.Left, Position.Right, Position.Top, Position.Bottom].map((side) =>
        <Handle key={side} type="source" id={side} position={side} />,
      )}
      <div
        className={cn("flow-tile", actions.plopping.has(n.id) && "plop")}
        data-kind={n.nodeKind}
        data-frozen={n.status === "snoozed" || undefined}
        style={{ width: CARD.width, minHeight: CARD.height }}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget && event.animationName === "node-plop") actions.finishPlop(n.id)
        }}
      >
        <Card
          size="sm"
          data-selected={selected || undefined}
          data-editing={actions.editingId === n.id || undefined}
          className={cn(
            "flow-face relative isolate overflow-visible",
            n.nodeKind === "task" && "task-surface",
            n.status === "merged" && "opacity-80",
          )}
          data-signal-card=""
          data-card-wash={n.cardWash ?? undefined}
          style={{ width: CARD.width, ...signalCardStyle(n, project) }}
        >
          <span aria-hidden className="signal-paint pointer-events-none absolute inset-0 -z-10 rounded-[inherit] border border-transparent" />
          {lit && (
            <span
              key={highlight.seq}
              aria-hidden
              className="remy-highlight pointer-events-none absolute inset-0 z-10 rounded-[inherit] ring-2 ring-brand ring-inset"
            />
          )}
          <SignalRow
            node={n}
            lod={lod}
            meta={<span className="block min-h-4 truncate">{canvasMeta(n, progress)}</span>}
            trailing={<StatusBadge n={n} />}
            actions={
              <span className={cn(
                "absolute right-1 bottom-2 inline-flex bg-(--signal-end) transition-opacity duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:duration-100",
                !selected && actions.editingId !== n.id && [
                  "[@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:opacity-0",
                  "[.flow-tile:is(:hover,:focus-within)_&]:opacity-100 [:focus-visible>.flow-tile_&]:opacity-100",
                ],
              )}>
                <CardActions
                  node={n}
                  edit={actions.edit}
                  kitchen={n.nodeKind === "task" ? actions.kitchen : undefined}
                  disabled={dragging}
                />
              </span>
            }
          />
          <CardPaintTarget node={n} dragging={dragging} />
        </Card>
      </div>
    </>
  )
}
