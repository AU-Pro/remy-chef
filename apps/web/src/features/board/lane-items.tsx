import { useState, type ComponentProps } from "react"
import type { Board, BoardDivider, BoardTask, Column } from "@remy/shared"
import { useWorkbench } from "@/app/workbench-state"
import { cardSurfaceStyle } from "@/components/card-colors"
import { KanbanItem } from "@/components/reui/kanban"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { act, write } from "@/lib/api"
import { TaskCard } from "./task-card"

type LaneItemsProps = Pick<ComponentProps<typeof TaskCard>,
  "density" | "mini" | "isDragging" | "highlight" | "open" | "focusRequirement" | "hoverRequirement"
> & {
  ids: string[]
  tasksById: Map<string, BoardTask>
  data: Board
  column: Column
  dimFor: string | null
  historyScope: string
}

export function LaneItems({ ids, tasksById, data, column, dimFor, historyScope, ...card }: LaneItemsProps) {
  // A task can have a saved divider in several lanes. Only this lane's anchor applies.
  const dividers = new Map<string, BoardDivider>()
  for (const divider of data.dividers ?? []) {
    if (divider.columnId !== column.id) continue
    const task = tasksById.get(divider.afterTaskId)
    if (task?.projectId === divider.projectId) dividers.set(task.id, divider)
  }

  return ids.map((id, index) => {
    const task = tasksById.get(id)
    if (!task) return null
    const lineage = data.lineage[id]
    const dimmed = !!dimFor && lineage?.requirement?.id !== dimFor
    return (
      <KanbanItem key={id} value={id} data-dimmed={dimmed || undefined} tabIndex={undefined} className="relative">
        <TaskCard {...card} n={task} column={column} dimmed={dimmed} lineage={lineage} />
        {!card.mini && index < ids.length - 1 && (
          <LaneDivider
            task={task}
            columnId={column.id}
            divider={dividers.get(id)}
            historyScope={historyScope}
            dragging={card.isDragging}
          />
        )}
      </KanbanItem>
    )
  })
}

function LaneDivider({ task, columnId, divider, historyScope, dragging }: {
  task: BoardTask
  columnId: string
  divider?: BoardDivider
  historyScope: string
  dragging: boolean
}) {
  const { projectMap } = useWorkbench()
  const [saving, setSaving] = useState(false)
  const project = task.projectId ? projectMap.get(task.projectId) : undefined
  const action = divider ? "移除挡板" : "新增挡板"
  const toggle = () => {
    if (saving) return
    setSaving(true)
    void act(async () => {
      if (divider) {
        await write("/board/dividers/" + divider.id, "DELETE", {}, historyScope)
      } else {
        await write("/board/dividers", "POST", {
          projectId: task.projectId,
          columnId,
          afterTaskId: task.id,
        }, historyScope)
      }
    }).finally(() => setSaving(false))
  }
  return (
    <Tooltip disableHoverablePopup>
      <TooltipTrigger
        type="button"
        className="board-divider absolute top-full flex cursor-pointer items-center focus-visible:outline-2 focus-visible:outline-ring"
        aria-label={action + " · 「" + task.title + "」下方"}
        aria-disabled={saving}
        inert={dragging}
        disabled={dragging}
        data-divider-id={divider?.id}
        style={divider ? cardSurfaceStyle({ projectId: task.projectId }, project) : undefined}
        onClick={toggle}
      >
        <span aria-hidden className="w-full rounded-full bg-(--project-tone-light) opacity-30 dark:bg-(--project-tone-dark)" />
      </TooltipTrigger>
      <TooltipContent align="end">{action}</TooltipContent>
    </Tooltip>
  )
}
