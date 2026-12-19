import { CARD } from "@/lib/geometry"
import { createContext, useContext } from "react"
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react"
import { cn } from "cn"
import { kindNames, stages, type WorkNode } from "@remy/shared"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card"
import { Progress } from "@/components/ui/progress"
import { KindTile, summary } from "@/components/node-meta"
import { taskStyle } from "@/features/board/board-colors"
import { CardActions } from "@/features/inspector/card-actions"
import { TaskFlame } from "./canvas-effects"
import { useWorkbench } from "@/app/workbench-state"

export { CARD }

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
  const task = n.nodeKind === "task"
  return (
    <>
      {[Position.Left, Position.Right, Position.Top, Position.Bottom].map((side) =>
        <Handle key={side} type="source" id={side} position={side} />,
      )}
      <div className={cn("flow-tile", actions.plopping.has(n.id) && "plop")} data-kind={n.nodeKind} data-frozen={n.status === "snoozed" || undefined}
        style={task ? taskStyle(n.cardColor) : undefined}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget && event.animationName === "node-plop") actions.finishPlop(n.id)
        }}>
        <Card
          size="sm"
          data-selected={selected || undefined}
          data-editing={actions.editingId === n.id || undefined}
          className={cn(
            "flow-face relative",
            task && "task-surface",
            n.status === "merged" && "opacity-80",
          )}
          style={{ width: CARD.width }}
        >
          <span aria-hidden="true" className={task ? "task-stripe" : "type-bar"} />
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
              {task && n.stage && (
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                  {stages.indexOf(n.stage) + 1}/{stages.length}
                </span>
              )}
            </div>
            <div className={task ? "task-title line-clamp-2 wrap-anywhere" : "line-clamp-2 text-sm leading-snug font-medium"}>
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
        </Card>
        <CardActions node={n} edit={actions.edit} kitchen={actions.kitchen} disabled={dragging} />
      </div>
    </>
  )
}
