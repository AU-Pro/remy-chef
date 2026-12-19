import { ChevronDown, ChevronRight, Plus, Send } from "lucide-react"
import { type Board, type BoardTask, type Column, type Project, type WorkNode } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/reui/badge"
import { Frame } from "@/components/reui/frame"
import {
  Kanban,
  KanbanBoard,
  KanbanColumn,
  KanbanColumnContent,
  KanbanItem,
  KanbanOverlay,
} from "@/components/reui/kanban"
import { ProjectIdentity } from "@/components/project-identity"
import { TaskCard } from "./task-card"
import { useBoardCommit } from "./use-board-commit"
import type { BoardDensity } from "./use-board-density"
import { groupTasks, type BoardGroups, type ProjectRow as Row, type QuickFilter } from "./board-matrix"
import type { BoardView } from "@remy/shared"

const priorityVariant = { P0: "destructive-light", P1: "warning-light", P2: "info-light" } as const

export function ProjectRow({
  row,
  zoom,
  data,
  view,
  quick,
  columns,
  groups,
  setGroups,
  collapsed,
  density,
  dimFor,
  dragging,
  columnDrag,
  historyScope,
  highlight,
  onToggle,
  onCreateTask,
  onLaunchNext,
  onEditProject,
  open,
  focusRequirement,
  hoverRequirement,
  onDragState,
}: {
  zoom: number
  row: Row
  data: Board
  view: BoardView
  quick: QuickFilter[]
  columns: Column[]
  groups: BoardGroups
  setGroups: (next: BoardGroups | ((old: BoardGroups) => BoardGroups)) => void
  collapsed: boolean
  density: BoardDensity
  dimFor: string | null
  dragging: boolean
  columnDrag: boolean
  historyScope: string
  highlight: { id: string; seq: number } | null
  onToggle: (key: string) => void
  onCreateTask: (projectId: string | null) => void
  onLaunchNext: (task: BoardTask, trigger: HTMLElement) => void
  onEditProject: (project: Project) => void
  open: (task: WorkNode, trigger?: HTMLElement) => void
  focusRequirement: (id: string) => void
  hoverRequirement: (id: string | null) => void
  onDragState: (dragging: boolean) => void
}) {
  const tasksById = new Map(row.tasks.map((task) => [task.id, task]))
  const fullGroups = groupTasks(row.tasks, columns, view.track)
  const commit = useBoardCommit({
    data,
    view,
    projectKey: row.key,
    historyScope,
    fullGroups,
    quick,
    canEdit: false,
    setGroups,
  })
  const progress = row.total ? Math.round((row.completed / row.total) * 100) : 0
  return (
    <section
      data-project-key={row.key}
      inert={columnDrag}
      className="flex w-max min-w-full flex-col gap-1 inert:opacity-60"
    >
      <header inert={dragging} className="sticky left-0 z-10 flex w-[min(100cqw,42rem)] flex-wrap items-center gap-2 bg-surface py-0.5">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-expanded={!collapsed}
          aria-label={(collapsed ? "展开" : "折叠") + (row.project?.name ?? "无项目")}
          onClick={() => onToggle(row.key)}
        >
          {collapsed ? <ChevronRight /> : <ChevronDown />}
        </Button>
        <ProjectIdentity project={row.project} name={row.project?.name ?? "无项目"} />
        <span className="h-1 w-16 overflow-hidden rounded-full bg-muted" aria-hidden>
          <span className="block h-full bg-primary" style={{ width: progress + "%" }} />
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">{row.completed}/{row.total}</span>
        {row.highestPriority && (
          <Badge variant={priorityVariant[row.highestPriority]}>{row.highestPriority}</Badge>
        )}
        {row.needsMe > 0 && (
          <Badge variant="warning-light" aria-label={"需要我 " + row.needsMe}>需要我 {row.needsMe}</Badge>
        )}
        {row.visibleTasks.length !== row.tasks.length && (
          <span className="text-xs text-muted-foreground tabular-nums">匹配 {row.visibleTasks.length}</span>
        )}
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={"在" + (row.project?.name ?? "无项目") + "新建 Task"}
          onClick={() => onCreateTask(row.project?.id ?? null)}
        >
          <Plus />
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={!row.nextTask || row.key === "none"}
          title={row.key === "none" ? "无项目不能派发下一个" : row.nextTask ? "派发下一个" : "没有可派发的 Task"}
          onClick={(event) => row.nextTask && onLaunchNext(row.nextTask, event.currentTarget)}
        >
          <Send />
          派发下一个
        </Button>
        {row.project && (
          <Button type="button" size="xs" variant="ghost" aria-label={row.project.name + " · 项目设置"}
            onClick={() => onEditProject(row.project!)}>
            项目设置
          </Button>
        )}
      </header>
      {!collapsed && (
        <Kanban
          className="pointer-events-none flex w-max"
          style={{ zoom }}
          {...commit.dragEvents}
          value={groups}
          onValueChange={setGroups}
          onValueCommit={commit.commit}
          getItemValue={(id) => id}
          restoreOnCancel
          onDragStart={({ active }) => {
            commit.capture(String(active.id))
            onDragState(true)
          }}
          onDragEnd={() => onDragState(false)}
          onDragCancel={() => {
            commit.clear()
            onDragState(false)
          }}
        >
          <KanbanBoard className="board-matrix-row flex w-max">
            {columns.map((column) => {
              const ids = groups[column.id] ?? []
              return (
                <KanbanColumn
                  key={column.id}
                  value={column.id}
                  data-project-key={row.key}
                  data-column-id={column.id}
                  render={<Frame variant="ghost" spacing="xs" />}
                  className="board-col board-lane pointer-events-auto flex min-h-16 shrink-0 flex-col"
                >
                  <KanbanColumnContent
                    value={column.id}
                    className="lane flex min-h-12 flex-col pt-1 pb-1.5 *:shrink-0"
                    role="group"
                    aria-label={(row.project?.name ?? "无项目") + " · " + column.name}
                  >
                    {ids.map((taskId) => {
                      const task = tasksById.get(taskId)
                      if (!task) return null
                      const lineage = data.lineage[task.id]
                      const dimmed = !!dimFor && lineage?.requirement?.id !== dimFor
                      return (
                        <KanbanItem value={task.id} key={task.id} data-dimmed={dimmed || undefined} tabIndex={-1}>
                          <TaskCard
                            n={task}
                            project={row.project}
                            column={column}
                            density={density}
                            dimmed={dimmed}
                            lineage={lineage}
                            isDragging={dragging}
                            highlight={highlight}
                            open={open}
                            focusRequirement={focusRequirement}
                            hoverRequirement={hoverRequirement}
                          />
                        </KanbanItem>
                      )
                    })}
                  </KanbanColumnContent>
                </KanbanColumn>
              )
            })}
          </KanbanBoard>
          <KanbanOverlay>
            {({ value }) => {
              const task = tasksById.get(String(value))
              const column = columns.find((item) => (groups[item.id] ?? []).includes(String(value)))
              return task && (
                <Frame style={{ zoom }} variant="ghost" spacing="xs" data-board-density={density} className="w-(--board-col-w)">
                  <TaskCard
                    preview
                    n={task}
                    project={row.project}
                    column={column}
                    density={density}
                    lineage={data.lineage[task.id]}
                    isDragging
                    highlight={null}
                  />
                </Frame>
              )
            }}
          </KanbanOverlay>
        </Kanban>
      )}
    </section>
  )
}
