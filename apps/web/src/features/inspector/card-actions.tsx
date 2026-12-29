import type { ReactElement } from "react"
import type { WorkNode } from "@remy/shared"
import { useWorkbench } from "@/app/workbench-state"
import { LocateIcon, PaintBrushIcon } from "@/components/scenes/rubber-hose-icons"
import { startBrush } from "@/app/use-card-paint"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { CardPropertiesButton, TaskPropertyActions } from "./card-properties"
import { TaskLaunch } from "./task-launch"
import { TaskLogButton } from "./task-log"

function ActionTooltip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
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
        <TaskLaunch taskId={node.id} title={node.title} cardSize="icon" disabled={disabled} />
      )}
      <CardPropertiesButton node={node} disabled={disabled}>
        {task && <TaskPropertyActions node={node} />}
      </CardPropertiesButton>
      <ActionTooltip label="格式刷">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={disabled}
          aria-label={"格式刷 · " + node.title}
          onClick={() => startBrush(node)}
        >
          <PaintBrushIcon />
        </Button>
      </ActionTooltip>
      {task && <TaskLogButton node={node} card disabled={disabled} />}
    </div>
  )
}
