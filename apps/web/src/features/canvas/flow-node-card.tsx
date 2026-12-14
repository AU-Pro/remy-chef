import { CARD } from "@/lib/geometry"
import { createContext, useContext } from "react"
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react"
import { ArrowUpRight } from "lucide-react"
import { cn } from "cn"
import { kindNames, stageNames, stages, type WorkNode } from "@remy/shared"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Badge } from "@/components/reui/badge"
import { KindTile, StageBadge, summary } from "@/components/node-meta"
import { CardActions } from "@/features/inspector/card-actions"
import { TaskFlame } from "./canvas-effects"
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

export function FlowNodeCard({ data, selected, dragging }: NodeProps<TileNode>) {
  const { n, progress } = data
  const actions = useContext(CanvasActionsContext)
  const { highlight } = useWorkbench()
  const lit = highlight?.id === n.id
  const text = summary(n.bodyMd)
  const secondaryAction = cn(
    "inline-flex transition-opacity duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:duration-100",
    !selected && actions.editingId !== n.id && [
      "[@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:opacity-0",
      "[.flow-tile:is(:hover,:focus-within)_&]:opacity-100 [:focus-visible>.flow-tile_&]:opacity-100",
    ],
  )
  return (
    <>
      <Handle type="target" position={Position.Left} />
      <div className={cn("flow-tile", actions.plopping.has(n.id) && "plop")} data-kind={n.nodeKind} data-frozen={n.status === "snoozed" || undefined}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget && event.animationName === "node-plop") actions.finishPlop(n.id)
        }}>
        <Card
          size="sm"
          data-selected={selected || undefined}
          data-editing={actions.editingId === n.id || undefined}
          className={cn(
            "flow-face relative",
            n.status === "merged" && "opacity-80",
          )}
          style={{ width: CARD.width }}
        >
          <span aria-hidden="true" className="type-bar" />
          {lit && (
            <span
              key={highlight.seq}
              aria-hidden
              className="remy-highlight pointer-events-none absolute inset-0 z-10 rounded-[inherit] ring-2 ring-brand ring-inset"
            />
          )}
          <CardHeader className="gap-2">
            <div className="flex items-center gap-2">
              <span className="type-icon size-7" aria-hidden="true">
                {data.executing ? <TaskFlame /> : <KindTile kind={n.nodeKind} />}
              </span>
              <span className="text-xs text-muted-foreground">
                {kindNames[n.nodeKind]}
              </span>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <StatusBadge n={n} />
                <span className={n.nodeKind === "task" ? "inline-flex" : secondaryAction}>
                  <CardActions node={n} edit={actions.edit} disabled={dragging} />
                </span>
              </div>
            </div>
            <div className="line-clamp-2 text-sm leading-snug font-medium">
              {n.title}
            </div>
          </CardHeader>
          {text && (
            <CardContent className="line-clamp-2 text-xs text-muted-foreground">
              {text}
            </CardContent>
          )}
          {n.nodeKind === "requirement" && (
            <CardFooter className="flex-col items-stretch gap-2">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Progress
                  value={Math.round((progress?.ratio ?? 0) * 100)}
                  aria-label="子 Task 完成度"
                  className="flex-1 gap-0 [&_[data-slot=progress-indicator]]:bg-brand"
                />
                <span className="tabular-nums">
                  {progress?.completed ?? 0}/{progress?.total ?? 0} 子 Task
                </span>
              </div>
            </CardFooter>
          )}
          {n.nodeKind === "task" && (
            <CardFooter className="items-center gap-2">
              <StageBadge stage={n.stage} />
              {n.stage && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {stages.indexOf(n.stage) + 1}/{stages.length}
                </span>
              )}
              <span className={cn("ml-auto", secondaryAction)}>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="nodrag nokey"
                  onClick={(e) => {
                    e.stopPropagation()
                    actions.kitchen(n)
                  }}
                >
                  去后厨看板
                  <ArrowUpRight aria-hidden="true" data-icon="inline-end" />
                </Button>
              </span>
            </CardFooter>
          )}
        </Card>
      </div>
      <Handle type="source" position={Position.Right} />
    </>
  )
}
