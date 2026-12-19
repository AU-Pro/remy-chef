import { useRef, useState, type ReactElement } from "react"
import { Archive, Palette, Snowflake, Sun } from "lucide-react"
import type { WorkNode } from "@remy/shared"
import { useWorkbench } from "@/app/workbench-state"
import { act } from "@/lib/api"
import { LocateIcon, MoreIcon } from "@/components/scenes/rubber-hose-icons"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTitle } from "@/components/ui/popover"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { CardColorPicker } from "@/features/board/card-color-picker"
import { freezeControl, useArchiveNode } from "./node-actions"
import { TaskLaunch } from "./task-launch"

function ActionTooltip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function TaskMenu({ node, disabled }: { node: WorkNode; disabled?: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [picking, setPicking] = useState(false)
  const archive = useArchiveNode()
  const freeze = freezeControl(node)
  return (
    <>
      <DropdownMenu>
        <ActionTooltip label="更多操作">
          <DropdownMenuTrigger
            render={
              <Button
                ref={trigger}
                type="button"
                variant="ghost"
                size="icon-xs"
                className="ml-auto"
                aria-label={"更多任务操作 · " + node.title}
                disabled={disabled}
              />
            }
          >
            <MoreIcon />
          </DropdownMenuTrigger>
        </ActionTooltip>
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
          <PopoverTitle className="sr-only">设置卡片背景色 · {node.title}</PopoverTitle>
          <CardColorPicker n={node} />
        </PopoverContent>
      </Popover>
    </>
  )
}

export function CardActions({ node, edit, kitchen, disabled }: {
  node: WorkNode
  edit?: (node: WorkNode, trigger: HTMLButtonElement) => void
  kitchen?: (node: WorkNode) => void
  disabled?: boolean
}) {
  const { locateOnCanvas } = useWorkbench()
  const task = node.nodeKind === "task"
  const destination = kitchen ? "去后厨看板" : "回菜品设计台定位"
  return (
    <div
      role="group"
      aria-label={(task ? "任务操作 · " : "卡片操作 · ") + node.title}
      className="task-actions nodrag nopan nokey flex items-center gap-1"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {task && (
        <ActionTooltip label={destination}>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            aria-label={destination}
            onClick={() => kitchen ? kitchen(node) : locateOnCanvas(node)}
          >
            <LocateIcon />
          </Button>
        </ActionTooltip>
      )}
      <ActionTooltip label="编辑">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="编辑"
          disabled={disabled || !edit}
          onClick={(event) => edit?.(node, event.currentTarget)}
        >
          <img
            src="/cursors/pencil.png"
            srcSet="/cursors/pencil.png 1x, /cursors/pencil@2x.png 2x"
            width={18}
            height={18}
            alt=""
            aria-hidden
            draggable={false}
            data-icon="inline-start"
            className="rh-art shrink-0 select-none"
          />
        </Button>
      </ActionTooltip>
      {task && (
        <>
          <TaskLaunch taskId={node.id} title={node.title} cardSize="icon" disabled={disabled} />
          <TaskMenu node={node} disabled={disabled} />
        </>
      )}
    </div>
  )
}
