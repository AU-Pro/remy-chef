import { createContext, useContext } from "react"
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react"
import { ArrowUpRight } from "lucide-react"
import { cn } from "cn"
import { kindNames, stages, type WorkNode } from "@remy/shared"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Badge } from "@/components/reui/badge"
import { KindTile, StageBadge, summary } from "@/components/node-meta"
import { useWorkbench } from "@/app/workbench-state"

export const CARD = { width: 248, height: 120 } as const

function StatusBadge({ n }: { n: WorkNode }) {
  if (n.status === "snoozed") return <Badge variant="info-light">已冻结</Badge>
  if (n.status === "merged") return <Badge variant="primary-light">已汇聚</Badge>
  if (n.status === "completed" && n.nodeKind !== "task")
    return <Badge variant="success-light">已完结</Badge>
  return null
}

export type CanvasActions = {
  mini: (id: string) => void
  kitchen: (n: WorkNode) => void
}
export const CanvasActionsContext = createContext<CanvasActions>({
  mini: () => {},
  kitchen: () => {},
})

export type TileData = {
  n: WorkNode
  progress?: { total: number; completed: number; ratio: number }
}
export type TileNode = Node<TileData, "tile">

export function FlowNodeCard({ data, selected }: NodeProps<TileNode>) {
  const { n, progress } = data
  const actions = useContext(CanvasActionsContext)
  const { highlight } = useWorkbench()
  const lit = highlight?.id === n.id
  const text = summary(n.bodyMd)
  return (
    <>
      <Handle type="target" position={Position.Left} />
      <Card
        size="sm"
        data-selected={selected || undefined}
        className={cn(
          "relative transition-colors hover:ring-ring/40 data-selected:ring-2 data-selected:ring-ring",
          n.status === "merged" && "opacity-80",
        )}
        style={{ width: CARD.width }}
      >
        {lit && (
          <span
            key={highlight.seq}
            aria-hidden
            className="remy-highlight pointer-events-none absolute inset-0 z-10 rounded-[inherit] ring-2 ring-brand ring-inset"
          />
        )}
        <CardHeader className="gap-2">
          <div className="flex items-center gap-2">
            <KindTile kind={n.nodeKind} />
            <span className="text-xs text-muted-foreground">
              {kindNames[n.nodeKind]}
            </span>
            <span className="ml-auto">
              <StatusBadge n={n} />
            </span>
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
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="nodrag self-end"
              onClick={(e) => {
                e.stopPropagation()
                actions.mini(n.id)
              }}
            >
              执行浮窗
              <ArrowUpRight data-icon="inline-end" />
            </Button>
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
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="nodrag ml-auto"
              onClick={(e) => {
                e.stopPropagation()
                actions.kitchen(n)
              }}
            >
              去后厨看板
              <ArrowUpRight data-icon="inline-end" />
            </Button>
          </CardFooter>
        )}
      </Card>
      <Handle type="source" position={Position.Right} />
    </>
  )
}
