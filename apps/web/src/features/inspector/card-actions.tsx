import { useRef, useState } from "react"
import { Archive, ArrowUpRight, LocateFixed, MoreHorizontal, Palette, Snowflake, Sun } from "lucide-react"
import type { WorkNode } from "@remy/shared"
import { useWorkbench } from "@/app/workbench-state"
import { act } from "@/lib/api"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTitle } from "@/components/ui/popover"
import { Separator } from "@/components/ui/separator"
import { CardColorPicker } from "@/features/board/card-color-picker"
import { freezeControl, useArchiveNode } from "./node-actions"
import { TaskLaunch } from "./task-launch"

function TaskMenu({ node, disabled }: { node: WorkNode; disabled?: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [picking, setPicking] = useState(false)
  const archive = useArchiveNode()
  const freeze = freezeControl(node)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              ref={trigger}
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={"更多任务操作 · " + node.title}
              title="更多操作"
              disabled={disabled}
            />
          }
        >
          <MoreHorizontal aria-hidden />
        </DropdownMenuTrigger>
        {/* Portals sit outside the card's .nokey ancestor in the DOM. */}
        <DropdownMenuContent align="end" finalFocus={!picking} className="nokey">
          <DropdownMenuItem onClick={() => setPicking(true)}>
            <Palette aria-hidden />改色
          </DropdownMenuItem>
          <DropdownMenuItem disabled={freeze.disabled} onClick={freeze.onClick}>
            {node.status === "snoozed" ? <Sun aria-hidden /> : <Snowflake aria-hidden />}
            {freeze.label}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => void act(() => archive(node.id))}>
            <Archive aria-hidden />归档
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Popover open={picking} onOpenChange={setPicking}>
        <PopoverContent anchor={trigger} finalFocus={trigger} align="end" className="nokey w-fit">
          <PopoverTitle className="sr-only">设置卡片标记色 · {node.title}</PopoverTitle>
          <CardColorPicker n={node} />
        </PopoverContent>
      </Popover>
    </>
  )
}

export function CardActions({ node, edit, kitchen, compact, disabled }: {
  node: WorkNode
  edit?: (node: WorkNode, trigger: HTMLButtonElement) => void
  kitchen?: (node: WorkNode) => void
  compact?: boolean
  disabled?: boolean
}) {
  const { locateOnCanvas } = useWorkbench()
  const editButton = (
        <Button
          type="button"
          variant={node.nodeKind === "task" ? "ghost" : "outline"}
          size={compact ? "icon-xs" : "sm"}
      className="nodrag nopan nokey grow"
      aria-label="编辑"
      title={compact ? "编辑任务" : undefined}
      disabled={disabled || !edit}
      onClick={(event) => {
        event.stopPropagation()
        edit?.(node, event.currentTarget)
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <img
        src="/cursors/pencil.png"
        srcSet="/cursors/pencil.png 1x, /cursors/pencil@2x.png 2x"
        width={18}
        height={18}
        alt=""
        aria-hidden
        draggable={false}
        data-icon={compact ? undefined : "inline-start"}
        className="rh-art shrink-0 select-none"
      />
      {!compact && "编辑"}
    </Button>
  )
  if (node.nodeKind !== "task") return editButton

  const destination = kitchen ? "去后厨看板" : "回菜品设计台定位"
  return (
    <div
      className="task-actions nodrag nopan nokey relative z-10"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div
        role="group"
        data-slot="button-group"
        aria-label={"任务操作 · " + node.title}
        className="flex items-center bg-card"
      >
        <Button
          type="button"
          variant="ghost"
          size={compact ? "icon-xs" : "sm"}
          className="grow"
          disabled={disabled}
          title={destination}
          aria-label={destination}
          onClick={() => kitchen ? kitchen(node) : locateOnCanvas(node)}
        >
          {kitchen ? <ArrowUpRight aria-hidden /> : <LocateFixed aria-hidden />}
          {!compact && (kitchen ? destination : "定位设计台")}
        </Button>
        <Separator orientation="vertical" />
        {editButton}
        <div className="flex grow bg-primary">
          <TaskLaunch taskId={node.id} title={node.title} cardSize={compact ? "xs" : "sm"} disabled={disabled} />
        </div>
        <TaskMenu node={node} disabled={disabled} />
      </div>
    </div>
  )
}
