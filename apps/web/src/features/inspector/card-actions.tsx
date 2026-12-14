import type { WorkNode } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { TaskLaunch } from "./task-launch"

export function CardActions({ node, edit, compact, disabled }: {
  node: WorkNode
  edit?: (node: WorkNode, trigger: HTMLButtonElement) => void
  compact?: boolean
  disabled?: boolean
}) {
  const editButton = (
    <Button
      type="button"
      variant="outline"
      size={compact ? "icon-sm" : "sm"}
      className="nodrag nopan nokey"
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

  return (
    <span role="group" aria-label={"任务操作 · " + node.title}
      className="nodrag nopan nokey relative z-10 inline-flex shrink-0 items-center gap-1">
      {editButton}
      <TaskLaunch taskId={node.id} title={node.title} cardSize="sm" disabled={disabled} />
    </span>
  )
}
