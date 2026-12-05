import {
  ArrowUpRight,
  Box,
  Copy,
  Focus,
  GitMerge,
  MoreHorizontal,
  PenLine,
  Snowflake,
  Split,
  Trash2,
  Workflow,
} from "lucide-react"
import type { Frame as FrameData, WorkNode } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Frame, FramePanel } from "@/components/reui/frame"

export type EvolutionOp = "merge" | "split" | "quick-task" | "freeze" | "unfreeze"
const isTopic = (n: WorkNode) => ["proposal", "idea"].includes(n.nodeKind)

export function SelectionBar({
  nodes,
  frame,
  edit,
  focus,
  duplicate,
  mini,
  kitchen,
  evolve,
  editFrame,
  archive,
}: {
  nodes: WorkNode[]
  frame?: FrameData
  edit: (n: WorkNode) => void
  focus: (id: string) => void
  duplicate: (n: WorkNode) => void
  mini: (id: string) => void
  kitchen: (n: WorkNode) => void
  evolve: (op: EvolutionOp) => void
  editFrame: (f: FrameData) => void
  archive: () => void
}) {
  const one = nodes.length === 1 ? nodes[0] : null
  const frozen = nodes.length > 0 && nodes.every((n) => n.status === "snoozed")
  const canMerge = nodes.length >= 2 && nodes.every(isTopic)
  const onlyFrame = frame && !nodes.length ? frame : null
  return (
    <Frame spacing="xs" className="pointer-events-auto bg-float">
      <FramePanel className="flex items-center gap-1">
        <span className="px-1.5 text-xs text-muted-foreground tabular-nums">
          {onlyFrame ? "矩形框" : "已选 " + nodes.length}
        </span>
        <Separator orientation="vertical" className="my-auto h-4" />
        {one && (
          <>
            <Button type="button" size="sm" variant="ghost" onClick={() => edit(one)}>
              <PenLine />
              编辑
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => focus(one.id)}>
              <Focus />
              聚焦
            </Button>
            {one.nodeKind === "requirement" && (
              <Button type="button" size="sm" variant="ghost" onClick={() => mini(one.id)}>
                执行浮窗
                <ArrowUpRight data-icon="inline-end" />
              </Button>
            )}
            {one.nodeKind === "task" && (
              <Button type="button" size="sm" variant="ghost" onClick={() => kitchen(one)}>
                去后厨看板
                <ArrowUpRight data-icon="inline-end" />
              </Button>
            )}
            {isTopic(one) && (
              <>
                <Button type="button" size="sm" variant="ghost" onClick={() => evolve("split")}>
                  <Split />
                  拆分
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => evolve("quick-task")}
                >
                  <Workflow />
                  快捷 Task
                </Button>
              </>
            )}
          </>
        )}
        {canMerge && (
          <Button type="button" size="sm" onClick={() => evolve("merge")}>
            <GitMerge />
            合并为需求
          </Button>
        )}
        {onlyFrame && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => editFrame(onlyFrame)}
          >
            <Box />
            编辑框
          </Button>
        )}
        {(nodes.length > 0 || onlyFrame) && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="更多操作"
                />
              }
            >
              <MoreHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end" className="w-40">
              {one && (
                <DropdownMenuItem onClick={() => duplicate(one)}>
                  <Copy />
                  复制
                </DropdownMenuItem>
              )}
              {nodes.length > 0 && (
                <DropdownMenuItem
                  onClick={() => evolve(frozen ? "unfreeze" : "freeze")}
                >
                  <Snowflake />
                  {frozen ? "解冻" : "冻结"}
                </DropdownMenuItem>
              )}
              {(one || onlyFrame) && (
                <>
                  {(one || nodes.length > 0) && <DropdownMenuSeparator />}
                  <DropdownMenuItem variant="destructive" onClick={archive}>
                    <Trash2 />
                    {one ? "归档" : "删除框"}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </FramePanel>
    </Frame>
  )
}
