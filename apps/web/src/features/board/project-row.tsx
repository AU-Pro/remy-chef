import type { CSSProperties, MouseEventHandler } from "react"
import { ChevronDown, ChevronRight, Plus, Send, Settings, type LucideIcon } from "lucide-react"
import { type Board, type BoardTask, type Column, type Project, type WorkNode } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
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
import { ProjectIdentity, projectColorOf } from "@/components/project-identity"
import { ProjectHeader } from "./project-sort"
import { TaskCard } from "./task-card"
import { useBoardCommit } from "./use-board-commit"
import type { BoardDensity } from "./use-board-density"
import { groupTasks, type BoardGroups, type ProjectRow as Row, type QuickFilter } from "./board-matrix"
import type { BoardView } from "@remy/shared"

const priorityVariant = { P0: "destructive-light", P1: "warning-light", P2: "info-light" } as const

function ProjectAction({ icon: Icon, label, tooltip = label, disabledReason, onClick }: {
  icon: LucideIcon
  label: string
  tooltip?: string
  disabledReason?: string
  onClick: MouseEventHandler<HTMLButtonElement>
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={
        <Button type="button" size="icon-xs" variant="outline" aria-label={label}
          disabled={!!disabledReason} focusableWhenDisabled className="aria-disabled:opacity-50"
          onClick={onClick} />
      }>
        <Icon aria-hidden />
      </TooltipTrigger>
      <TooltipContent>{tooltip}{disabledReason && `（${disabledReason}）`}</TooltipContent>
    </Tooltip>
  )
}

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
  sortIndex,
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
  sortIndex?: number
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
  const color = projectColorOf(row.project)
  const tone = color && !color.startsWith("#") ? `var(--color-${color}-500)` : color
  const progress = row.total ? Math.round((row.completed / row.total) * 100) : 0
  return (
    <section
      data-project-key={row.key}
      inert={columnDrag}
      className="relative flex w-max min-w-full flex-col gap-1 inert:opacity-60"
    >
      <ProjectHeader
        row={row}
        sortIndex={sortIndex}
        dragging={dragging}
        data-project-color={color}
        style={tone ? { "--project-tone": tone } as CSSProperties : undefined}
        className="sticky left-0 z-10 flex w-[min(100cqw,42rem)] flex-wrap items-center gap-2 bg-surface py-1.5 pl-1"
      >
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
        <ProjectIdentity project={row.project} />
        <span data-project-progress className="h-1 w-16 overflow-hidden rounded-full bg-muted" aria-hidden>
          <span className="block h-full bg-primary" style={{ width: progress + "%" }} />
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">{row.completed}/{row.total}</span>
        {row.highestPriority && (
          <Badge variant={priorityVariant[row.highestPriority]} className="dark:[--info:var(--board-tone-primary-title)]">{row.highestPriority}</Badge>
        )}
        {row.needsMe > 0 && (
          <Badge variant="warning-light" aria-label={"需要我 " + row.needsMe}>需要我 {row.needsMe}</Badge>
        )}
        {row.visibleTasks.length !== row.tasks.length && (
          <span className="text-xs text-muted-foreground tabular-nums">匹配 {row.visibleTasks.length}</span>
        )}
        <div
          role="group"
          aria-label="项目操作"
          className="inline-flex items-center gap-1"
          onMouseDown={(event) => event.stopPropagation()}
          onTouchStart={(event) => event.stopPropagation()}
        >
          <ProjectAction
            icon={Plus}
            label={"在" + (row.project?.name ?? "无项目") + "新建 Task"}
            tooltip="新建 Task"
            onClick={() => onCreateTask(row.project?.id ?? null)}
          />
          <ProjectAction
            icon={Send}
            label="派发下一个"
            disabledReason={row.key === "none" ? "无项目不能派发下一个" : row.nextTask ? undefined : "没有可派发的 Task"}
            onClick={(event) => row.nextTask && onLaunchNext(row.nextTask, event.currentTarget)}
          />
          {row.project && (
            <ProjectAction
              icon={Settings}
              label={row.project.name + " · 项目设置"}
              tooltip="项目设置"
              onClick={() => onEditProject(row.project!)}
            />
          )}
        </div>
      </ProjectHeader>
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
                        <KanbanItem value={task.id} key={task.id} data-dimmed={dimmed || undefined} tabIndex={undefined}>
                          <TaskCard
                            n={task}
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
