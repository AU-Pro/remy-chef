import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import type { BoardDensity } from "./use-board-density"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { kindIcons } from "@/components/node-meta"
import { NewTaskIcon } from "@/components/scenes/rubber-hose-icons"
import { cn } from "cn"
import {
  ColumnType,
  stageNames,
  stages,
  type Board,
  type BoardTask,
  type BoardView,
  type Column,
  type WorkNode,
} from "@remy/shared"
import { act, useResource, write } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Frame, FrameHeader, FramePanel } from "@/components/reui/frame"
import { Alert, AlertAction, AlertTitle } from "@/components/reui/alert"
import {
  Kanban,
  KanbanBoard,
  KanbanItem,
  KanbanOverlay,
} from "@/components/reui/kanban"
import { Skeleton } from "@/components/ui/skeleton"
import { Blank, Failure, usePrompt } from "@/components/common"
import { useChildTask } from "@/components/use-child-task"
import { reveal } from "@/app/motion"
import { boardPath, useWorkbench, type Track } from "@/app/workbench-state"
import { requirementOptions } from "@/features/dock/frame-navigator"
import { BoardToolbar } from "./board-toolbar"
import { BoardLane } from "./board-lane"
import { boardColors, colorLabels } from "./board-colors"
import { TaskCard } from "./task-card"
import { useBoardCommit, type Columns } from "./use-board-commit"
import { BoardColumnHeader } from "./board-column-header"
import { ProjectSort } from "./project-sort"
import { ProjectRow } from "./project-row"
import {
  EMPTY_KEY,
  PROJECT_ORDER_KEY,
  projectOrder,
  readProjectOrder,
  moveProject,
  buildProjectRows,
  emptyGroups,
  groupTasks,
  matchesQuick,
  readCollapsed,
  writeCollapsed,
  type QuickFilter,
} from "./board-matrix"
import { useBoardDensity } from "./use-board-density"
import { useTaskLaunch } from "@/features/inspector/task-launch"
import "./board-density.css"
import { CardPaintBar } from "@/app/card-paint-bar"
import { exitBrush, usePaintState } from "@/app/use-card-paint"

const typeLabels = ["待办", "进行", "审核", "完成", "自定义"]

type Mini = { requirementId: string; filter: string; completed?: WorkNode }

export function KitchenBoard({ mini }: { mini?: Mini }) {
  const wb = useWorkbench()
  const ask = usePrompt()
  const reduced = useReducedMotion()
  const track: Track = mini ? "global" : wb.boardTrack
  const filter = mini ? mini.filter : wb.boardFilter
  const project = wb.projects.find((p) => p.id === filter)
  const view: BoardView = { track, filter, requirementId: mini?.requirementId }
  const q = useResource<Board>(boardPath(track, filter, mini?.requirementId))
  const addChild = useChildTask(mini?.requirementId ?? "")
  const [hoverReq, setHoverReq] = useState<string | null>(null)
  const matrix = !mini && track === "global"
  const scope =
    track === "project" && project?.boardMode === "custom"
      ? { scope: "project" as const, projectId: project.id }
      : { scope: "global" as const, projectId: null }
  const canEdit =
    !mini && (track === "global" || project?.boardMode === "custom")

  const createTask = (projectId?: string | null) =>
    mini
      ? addChild()
      : act(async () => {
          const fields = await ask({
            title: "新建 Task",
            fields: [
              { key: "title", label: "Task 标题" },
              {
                key: "projectId",
                label: "所属项目",
                options: [
                  ["none", "无项目"],
                  ...wb.projects.map((p) => [p.id, p.name] as [string, string]),
                ],
                value: projectId === null ? "none" : projectId ?? wb.boardProject?.id ?? "none",
              },
            ],
            submit: "创建 Task",
          })
          if (fields) {
            const n = await write<WorkNode>("/nodes", "POST", {
              title: fields.title,
              nodeKind: "task",
              projectId: fields.projectId === "none" ? null : fields.projectId,
            })
            wb.nodesCreated([n])
            wb.openInspector(n)
          }
        })

  const edit = (col?: Column) =>
    act(async () => {
      const v = await ask({
        title: col ? "编辑泳道列" : "新增泳道列",
        fields: [
          { key: "name", label: "列名", value: col?.name },
          {
            key: "subtitle",
            label: "副标题",
            value: col?.subtitle ?? "",
            optional: true,
          },
          {
            key: "columnType",
            label: "列类型",
            options: ColumnType.options.map((t, i) => [t, typeLabels[i]]),
            value: col?.columnType ?? "custom",
          },
          {
            key: "colorToken",
            label: "标识颜色",
            swatches: boardColors.map((t) => [t, colorLabels[t], `var(--board-tone-${t}-border-strong)`]),
            value: col?.colorToken ?? "muted",
          },
          {
            key: "bindings",
            label: "绑定阶段（按顺序输入，用顿号分隔）",
            value: col?.boundStages.map((s) => stageNames[s]).join("、"),
            optional: true,
          },
        ],
        description:
          "可选阶段为" +
          stages.map((s) => stageNames[s]).join("、") +
          "。留空即为手动列。",
      })
      if (!v) return
      const boundStages = v.bindings
        .split(/[,，、]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((name) => {
          const stage = stages.find((s) => stageNames[s] === name || s === name)
          if (!stage) throw Error("未知阶段：" + name)
          return stage
        })
      const body = {
        name: v.name,
        subtitle: v.subtitle,
        columnType: v.columnType,
        colorToken: v.colorToken,
        boundStages,
      }
      await write(
        "/board/columns" + (col ? "/" + col.id : ""),
        col ? "PATCH" : "POST",
        col ? body : { ...scope, ...body },
      )
    })

  const remove = (col: Column) =>
    act(async () => {
      const options = (q.data?.columns ?? [])
        .filter((k) => k.id !== col.id)
        .map((k) => [k.id, k.name] as [string, string])
      if (!options.length) throw Error("至少保留一列")
      const v = await ask({
        title: "删除「" + col.name + "」？",
        description:
          "整个模板内有 " +
          col.activeCount +
          " 条活动 Task、" +
          col.archivedCount +
          " 条归档 Task 引用这列。",
        confirm: true,
        submit: "迁移并删除",
        fields: [{ key: "replacementColumnId", label: "承接列", options }],
      })
      if (v) await write("/board/columns/" + col.id, "DELETE", v)
    })

  const focusId = mini ? null : wb.boardFocus
  const focus = focusId && q.data ? requirementOptions(q.data).find((r) => r.id === focusId) : undefined
  const { setBoardFocus } = wb
  useEffect(() => {
    // Wait for fresh lineage after a canvas edit or conversion.
    if (focusId && q.isSuccess && !q.isFetching && !focus) setBoardFocus(null)
  }, [focusId, q.isSuccess, q.isFetching, focus, setBoardFocus])
  const alert = reveal(reduced, { y: -4 })

  const body = q.error ? (
    <div className="max-w-md">
      <Failure error={q.error} retry={q.refetch} />
    </div>
  ) : !q.data ? (
    <BoardSkeleton mini={!!mini} />
  ) : matrix ? (
    <MatrixBoard
      data={q.data}
      view={view}
      canEdit={canEdit}
      dimFor={focusId ?? hoverReq}
      edit={edit}
      remove={remove}
      createTask={createTask}
      setHoverReq={setHoverReq}
    />
  ) : (
    <LaneBoard
      data={q.data}
      view={view}
      mini={!!mini}
      canEdit={canEdit}
      dimFor={focusId ?? hoverReq}
      edit={edit}
      remove={remove}
      add={mini?.completed ? undefined : () => void createTask()}
      emptyAction={
        mini?.completed
          ? { label: "查看需求", run: () => wb.openInspector(mini.completed!) }
          : { label: mini ? "新增子 Task" : "新建 Task", run: () => void createTask() }
      }
      setHoverReq={setHoverReq}
    />
  )

  if (mini)
    return (
      <div className="flex min-h-0 flex-col gap-2">
        {!mini.completed && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="self-start"
            onClick={() => void createTask()}
          >
            <NewTaskIcon />
            新增子 Task
          </Button>
        )}
        <div className="board-scroll flex min-h-0 flex-col overflow-auto overscroll-x-contain">{body}</div>
      </div>
    )

  return (
    <BoardChrome
      data={q.data}
      canEdit={canEdit}
      createTask={() => void createTask()}
      addColumn={() => void edit()}
      focus={focus}
      alert={alert}
      body={body}
      matrix={matrix}
    />
  )
}

function BoardChrome({
  data,
  canEdit,
  createTask,
  addColumn,
  focus,
  alert,
  body,
  matrix,
}: {
  data?: Board
  canEdit: boolean
  createTask: () => void
  addColumn: () => void
  focus?: ReturnType<typeof requirementOptions>[number]
  alert: ReturnType<typeof reveal>
  body: ReactNode
  matrix: boolean
}) {
  const wb = useWorkbench()
  const focusId = focus?.id ?? null
  const scrollRef = useRef<HTMLDivElement>(null)
  const [quick, setQuick] = useState<QuickFilter[]>([])
  const clearFilters = () => {
    wb.setBoardFilter("all")
    wb.setBoardFocus(null)
    setQuick([])
  }
  const [showEmpty, setShowEmpty] = useState(() => localStorage.getItem(EMPTY_KEY) === "1")
  const { boardDragging: dragging, setBoardDragging: setDragging } = wb
  const locatedFocus = useRef<string | null>(null)
  useEffect(() => {
    if (!data) return
    const firstFocus = focusId && focusId !== locatedFocus.current
    locatedFocus.current = focusId
    if (!wb.boardLocate && !firstFocus) return
    const targets = wb.boardLocate
      ? data.tasks.filter((task) => task.id === wb.boardLocate!.id)
      : data.tasks.filter((task) => data.lineage[task.id]?.requirement?.id === focusId)
    const target = targets.find((task) => matchesQuick(task, quick, data.stalledThresholdDays)) ?? targets[0]
    if (!target) return
    const matching = quick.filter((filter) => matchesQuick(target, [filter], data.stalledThresholdDays))
    if (matching.length !== quick.length) setQuick(matching)
    if (!wb.boardLocate) wb.locateBoardTask(target.id)
  }, [data, focusId, quick, wb.boardLocate])
  const { density, setDensity } = useBoardDensity({
    enabled: true,
    zoom: wb.boardZoom / 100,
    dragging,
    scrollRef,
    onBeforeChange: () => wb.transfer.cancel(),
  })
  useEffect(() => {
    localStorage.setItem(EMPTY_KEY, showEmpty ? "1" : "0")
  }, [showEmpty])
  useLayoutEffect(() => {
    const node = scrollRef.current
    if (!node) return
    const header = node.querySelector<HTMLElement>("[data-board-header]")
    const rows = [...node.querySelectorAll<HTMLElement>("section[data-project-key] > header")]
    const measure = () => {
      const rowHeight = Math.max(0, ...rows.map((row) => row.offsetHeight))
      node.style.setProperty("--board-stick-top", (header?.offsetHeight ?? 0) + rowHeight + "px")
    }
    measure()
    const observer = new ResizeObserver(measure)
    if (header) observer.observe(header)
    for (const row of rows) observer.observe(row)
    return () => observer.disconnect()
  }, [density, data, quick, showEmpty, wb.projects, matrix])
  return (
    <BoardFilterContext.Provider value={{ quick, clearFilters, showEmpty, density, dragging, setDragging }}>
      <section
        aria-label="后厨看板"
        className="flex h-full min-h-0 flex-col gap-3 pt-(--header-h) pb-4"
      >
        <div inert={dragging} className="@container flex flex-col gap-3 pr-(--inset-r) pl-(--inset-l)">
          <CardPaintBar inline />
          <BoardToolbar
            data={data}
            canEdit={canEdit}
            createTask={createTask}
            addColumn={addColumn}
            density={density}
            setDensity={setDensity}
            quick={quick}
            setQuick={setQuick}
            showEmpty={showEmpty}
            setShowEmpty={setShowEmpty}
            onClear={clearFilters}
          />
          <AnimatePresence initial={false}>
            {focus && (
              <motion.div key="focus" {...alert}>
                <Alert variant="info">
                  <kindIcons.requirement />
                  <AlertTitle className="text-foreground">
                    正在聚焦：{focus.title}
                    <span className="text-muted-foreground tabular-nums">
                      {" "}
                      · {focus.count} 个子 Task
                    </span>
                  </AlertTitle>
                  <AlertAction className="flex gap-1">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        wb.locateOnCanvas(focus)
                      }
                    >
                      回菜品设计台
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => wb.setBoardFocus(null)}
                    >
                      退出聚焦
                    </Button>
                  </AlertAction>
                </Alert>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <div
          ref={scrollRef}
          data-board-scroll
          onClick={({ target, currentTarget }) => {
            if (!(target instanceof Element) || !currentTarget.contains(target)) return
            if (target.closest("[data-slot=kanban-item], button, a, [data-dragging=true]")) return
            exitBrush()
            wb.setBoardFocus(null)
          }}
          data-board-density={density}
          className="board-scroll @container mr-(--inset-r) ml-(--inset-l) flex min-h-0 flex-1 flex-col overflow-auto overscroll-x-contain"
        >
          {body}
        </div>
      </section>
    </BoardFilterContext.Provider>
  )
}

const BoardFilterContext = createContext<{
  quick: QuickFilter[]
  clearFilters: () => void
  showEmpty: boolean
  density: BoardDensity
  dragging: boolean
  setDragging: (dragging: boolean) => void
}>({
  quick: [],
  clearFilters: () => {},
  showEmpty: false,
  density: "standard",
  dragging: false,
  setDragging: () => {},
})

function BoardSkeleton({ mini }: { mini: boolean }) {
  return (
    <div
      role="status"
      aria-label="正在载入后厨看板"
      className="flex w-max gap-3"
    >
      {Array.from({ length: mini ? 3 : 5 }, (_, i) => (
        <Frame key={i} spacing="sm" className={mini ? "w-[256px]" : "board-col"}>
          <FrameHeader>
            <Skeleton className="h-5 w-24" />
          </FrameHeader>
          <FramePanel fit className="flex flex-col gap-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
          </FramePanel>
        </Frame>
      ))}
    </div>
  )
}

function LaneBoard({
  data,
  view,
  mini,
  canEdit,
  dimFor,
  edit,
  remove,
  add,
  emptyAction,
  setHoverReq,
}: {
  data: Board
  view: BoardView
  mini: boolean
  canEdit: boolean
  dimFor: string | null
  edit: (c: Column) => void
  remove: (c: Column) => void
  add?: () => void
  emptyAction: { label: string; run: () => void }
  setHoverReq: (id: string | null) => void
}) {
  const wb = useWorkbench()
  const filters = useContext(BoardFilterContext)
  const grouped = () => groupTasks(
    data.tasks.filter((task) => mini || matchesQuick(task, filters.quick, data.stalledThresholdDays)),
    data.columns,
    view.track,
  )
  const tasksById = new Map(data.tasks.map((n) => [n.id, n]))
  const painting = !!usePaintState().brush
  const [groups, setGroups] = useState<Columns>(grouped)
  const [drag, setDrag] = useState<{ scrollTop: number } | null>(null)
  const { highlight, transfer, boardLocate, setBoardLocate } = wb
  useEffect(() => {
    if (mini || !boardLocate) return
    const card = document.querySelector(`[data-board-scroll] [data-slot=kanban-item][data-value="${CSS.escape(boardLocate.id)}"] .task-card`)
    if (!card) return
    card.scrollIntoView({ block: "nearest", inline: "center" })
    transfer.forTask("board", boardLocate.id)?.ready()
    setBoardLocate(null)
  }, [mini, boardLocate, setBoardLocate, transfer, groups])
  useEffect(() => setGroups(grouped()), [data, view.track, filters.quick])
  const historyScope = mini ? wb.historyScope : view.filter
  const commit = useBoardCommit({
    data,
    view,
    projectKey: view.filter,
    historyScope,
    fullGroups: groupTasks(data.tasks, data.columns, view.track),
    quick: filters.quick,
    canEdit,
    setGroups,
  })
  const focusRequirement = (id: string) => {
    if (mini) return
    wb.setBoardFocus(requirementOptions(data).find((r) => r.id === id) ?? null)
    setHoverReq(null)
  }
  const zoom = mini ? 1 : wb.boardZoom / 100
  const density = mini ? "standard" : filters.density
  return (
    <>
      <Kanban
        className={cn("pointer-events-none flex min-h-0 w-max flex-col", !mini && "flex-1")}
        style={{ zoom }}
        {...commit.dragEvents}
        value={groups}
        onValueChange={setGroups}
        onValueCommit={commit.commit}
        getItemValue={(id) => id}
        restoreOnCancel
        onDragStart={({ activatorEvent, active }) => {
          if (painting) return
          commit.capture(String(active.id))
          const source = activatorEvent.target
          const list = source instanceof Element ? source.closest(".board-lane")?.querySelector(".lane") : null
          setDrag({ scrollTop: list?.scrollTop ?? 0 })
          filters.setDragging(true)
          setHoverReq(null)
        }}
        onDragEnd={() => {
          setDrag(null)
          filters.setDragging(false)
        }}
        onDragCancel={() => {
          commit.clear()
          setDrag(null)
          filters.setDragging(false)
        }}
      >
        <KanbanBoard
          className={cn("flex min-h-0 w-max", mini ? "gap-2" : "gap-4 pb-2")}
        >
          {data.columns.map((c) => {
            const tasks = groups[c.id] ?? []
            return (
              <BoardLane
                key={c.id}
                column={c}
                count={tasks.length}
                mini={mini}
                density={density}
                canEdit={canEdit}
                edit={edit}
                remove={remove}
                add={add}
              >
                {tasks.map((taskId) => {
                  const n = tasksById.get(taskId)
                  if (!n) return null
                  const lineage = data.lineage[n.id]
                  const dimmed =
                    !!dimFor && lineage?.requirement?.id !== dimFor
                  return (
                    <KanbanItem
                      value={n.id}
                      key={n.id}
                      data-dimmed={dimmed || undefined}
                      tabIndex={undefined}
                    >
                      <TaskCard
                        n={n}
                        column={c}
                        density={density}
                        mini={mini}
                        dimmed={dimmed}
                        lineage={lineage}
                        isDragging={!!drag}
                        highlight={highlight}
                        open={wb.openInspector}
                        focusRequirement={focusRequirement}
                        hoverRequirement={mini ? () => {} : setHoverReq}
                      />
                    </KanbanItem>
                  )
                })}
              </BoardLane>
            )
          })}
        </KanbanBoard>
        <KanbanOverlay>
          {({ value, variant }) => {
            const column = data.columns.find((c) => variant === "column" ? c.id === value : groups[c.id]?.includes(String(value)))
            if (!column) return null
            if (variant === "column") {
              const cards = groups[column.id] ?? []
              return (
                <div className="h-full" style={{ zoom }} data-board-density={density}>
                  <BoardLane preview previewScrollTop={drag?.scrollTop} column={column} count={cards.length} mini={mini}
                    density={density} canEdit={canEdit} edit={edit} remove={remove} add={add}>
                    {cards.map((id) => {
                      const task = tasksById.get(id)
                      return task && <TaskCard key={id} preview mini={mini} n={task} column={column} density={density}
                        lineage={data.lineage[id]} isDragging highlight={null} />
                    })}
                  </BoardLane>
                </div>
              )
            }
            const task = tasksById.get(String(value))
            return task && (
              <Frame style={{ zoom }} spacing={density === "compact" ? "xs" : "sm"} data-board-density={density} className={mini ? "w-[256px]" : "w-(--board-col-w)"}>
                <TaskCard preview mini={mini} n={task} column={column} density={density} lineage={data.lineage[task.id]} isDragging highlight={null} />
              </Frame>
            )
          }}
        </KanbanOverlay>
      </Kanban>
      {mini && !data.tasks.length && (
        <Blank
          title="这里还没有子 Task"
          description={
            emptyAction.label === "查看需求"
              ? "此需求已关闭新增子项入口。"
              : "派生第一条子 Task，开始跟进执行。"
          }
          action={emptyAction.label}
          actionIcon={add && <NewTaskIcon />}
          onClick={emptyAction.run}
        />
      )}
    </>
  )
}

function MatrixBoard({
  data,
  view,
  canEdit,
  dimFor,
  edit,
  remove,
  createTask,
  setHoverReq,
}: {
  data: Board
  view: BoardView
  canEdit: boolean
  dimFor: string | null
  edit: (c: Column) => void
  remove: (c: Column) => void
  createTask: (projectId?: string | null) => void
  setHoverReq: (id: string | null) => void
}) {
  const wb = useWorkbench()
  const zoom = wb.boardZoom / 100
  const launch = useTaskLaunch()
  const filters = useContext(BoardFilterContext)
  // Keep the drag layout stable. ProjectRow still passes live data to useBoardCommit.
  const [dragData, setDragData] = useState<Board | null>(null)
  const layout = dragData ?? data
  const setDragging = (active: boolean) => {
    setDragData(active ? data : null)
    filters.setDragging(active)
  }
  const [savedOrder, setSavedOrder] = useState(readProjectOrder)
  const order = useMemo(() => projectOrder(savedOrder, wb.projects), [savedOrder, wb.projects])
  useEffect(() => {
    const syncOrder = (event: StorageEvent) => {
      if (event.key === PROJECT_ORDER_KEY) setSavedOrder(readProjectOrder())
    }
    window.addEventListener("storage", syncOrder)
    return () => window.removeEventListener("storage", syncOrder)
  }, [])
  const orderedProjects = useMemo(() => {
    const byId = new Map(wb.projects.map((project) => [project.id, project]))
    return order.flatMap((id) => byId.get(id) ?? [])
  }, [order, wb.projects])
  const rows = useMemo(() => buildProjectRows({
    data: layout,
    projects: orderedProjects,
    filter: view.filter,
    track: view.track,
    filters: { quick: filters.quick, showEmpty: filters.showEmpty || view.filter !== "all" },
  }), [layout, orderedProjects, view.filter, view.track, filters.quick, filters.showEmpty])
  const sortableIds = view.filter === "all" ? rows.flatMap((row) => row.project?.id ?? []) : []
  function saveOrder(from: string, to: string) {
    const next = moveProject(order, sortableIds, from, to)
    if (next === order) return
    localStorage.setItem(PROJECT_ORDER_KEY, JSON.stringify(next))
    setSavedOrder(next)
  }
  const keys = [...wb.projects.map((project) => project.id), "none"]
  const [collapsed, setCollapsed] = useState(() => readCollapsed(keys))
  const [headerGroups, setHeaderGroups] = useState(() => emptyGroups(data.columns))
  const [rowGroups, setRowGroups] = useState<Record<string, Columns>>({})
  const [columnDrag, setColumnDrag] = useState<"dragging" | "saving" | null>(null)

  useEffect(() => {
    setCollapsed((old) => {
      const next = new Set([...old].filter((key) => keys.includes(key)))
      writeCollapsed(next)
      return next
    })
  }, [keys.join("|")])

  useEffect(() => {
    setHeaderGroups(emptyGroups(layout.columns))
    const next: Record<string, Columns> = {}
    for (const row of rows) next[row.key] = groupTasks(row.visibleTasks, layout.columns, view.track)
    setRowGroups(next)
  }, [layout, rows, view.track])

  const { highlight, transfer, boardLocate, setBoardLocate } = wb
  useEffect(() => {
    const targetId = boardLocate?.id
    if (!targetId) return
    const task = data.tasks.find((item) => item.id === targetId)
    if (!task) return
    const key = task.projectId ?? "none"
    if (collapsed.has(key)) {
      setCollapsed((old) => {
        const next = new Set(old)
        next.delete(key)
        writeCollapsed(next)
        return next
      })
      return
    }
    const card = document.querySelector(`[data-board-scroll] [data-slot=kanban-item][data-value="${CSS.escape(targetId)}"] .task-card`)
    if (!card) return
    card.scrollIntoView({ block: "nearest", inline: "center" })
    transfer.forTask("board", targetId)?.ready()
    setBoardLocate(null)
  }, [boardLocate, setBoardLocate, transfer, collapsed, rowGroups, data.tasks])

  const focusRequirement = (id: string) => {
    wb.setBoardFocus(requirementOptions(data).find((r) => r.id === id) ?? null)
    setHoverReq(null)
  }

  const endColumnDrag = () => {
    setColumnDrag(null)
    setDragging(false)
  }

  const reorder = (next: Columns) => {
    setHeaderGroups(next)
    // ReUI calls onDragEnd first. Keep the board locked through the PUT and refresh.
    setColumnDrag("saving")
    setDragging(true)
    void act(async () => {
      try {
        const col = data.columns[0]
        await write("/board/columns/order", "PUT", {
          scope: col.scope,
          projectId: col.projectId,
          columnIds: Object.keys(next),
        }, view.filter)
      } catch (error) {
        setHeaderGroups(emptyGroups(data.columns))
        throw error
      } finally {
        endColumnDrag()
      }
    })
  }

  const orderedColumns = Object.keys(headerGroups)
    .map((id) => layout.columns.find((column) => column.id === id))
    .filter((column): column is Column => !!column)

  return (
    <div className="flex w-max min-w-full flex-col gap-3" inert={columnDrag === "saving"}>
      <div data-board-header inert={!!dragData && !columnDrag} className="sticky top-0 z-20 bg-surface pb-1">
        <Kanban
          className="flex w-max"
          style={{ zoom }}
          value={headerGroups}
          onValueChange={setHeaderGroups}
          onValueCommit={(next, meta) => {
            if (meta.kind === "column") reorder(next)
          }}
          getItemValue={(id) => id}
          restoreOnCancel
          onDragStart={() => {
            setColumnDrag("dragging")
            setDragging(true)
          }}
          onDragEnd={endColumnDrag}
          onDragCancel={() => {
            setHeaderGroups(emptyGroups(data.columns))
            endColumnDrag()
          }}
        >
          <KanbanBoard className="board-header-row flex w-max">
            {orderedColumns.map((column) => (
              <BoardColumnHeader
                key={column.id}
                column={column}
                count={data.tasks.filter((task) => (view.track === "global" ? task.globalBoardColumnId : task.boardColumnId) === column.id).length}
                canEdit={canEdit}
                edit={edit}
                remove={remove}
              />
            ))}
          </KanbanBoard>
          <KanbanOverlay>
            {({ value }) => {
              const column = data.columns.find((item) => item.id === value)
              return column && (
                <div style={{ zoom }} data-board-density={filters.density}>
                  <BoardColumnHeader preview column={column} count={0} canEdit={canEdit} edit={edit} remove={remove} />
                </div>
              )
            }}
          </KanbanOverlay>
        </Kanban>
      </div>
      <ProjectSort ids={sortableIds} onMove={saveOrder} onDragState={setDragging}>
        {rows.map((row, index) => (
          <ProjectRow
            key={row.key}
            row={row}
            sortIndex={row.project && sortableIds.length > 1 ? index : undefined}
            zoom={zoom}
            data={data}
            view={view}
            quick={filters.quick}
            columns={orderedColumns}
            groups={rowGroups[row.key] ?? emptyGroups(orderedColumns)}
            setGroups={(next) => setRowGroups((old) => ({
              ...old,
              [row.key]: typeof next === "function" ? next(old[row.key] ?? emptyGroups(orderedColumns)) : next,
            }))}
            collapsed={collapsed.has(row.key)}
            density={filters.density}
            dimFor={dimFor}
            dragging={filters.dragging}
            columnDrag={!!columnDrag}
            historyScope={view.filter === "all" ? "all" : view.filter}
            highlight={highlight}
            onToggle={(key) => setCollapsed((old) => {
              const next = new Set(old)
              if (next.has(key)) next.delete(key)
              else next.add(key)
              writeCollapsed(next)
              return next
            })}
            onCreateTask={(projectId) => void createTask(projectId)}
            onLaunchNext={(task, trigger) => {
              wb.locateBoardTask(task.id)
              launch({ taskId: task.id, trigger })
            }}
            onEditProject={(project) => wb.openProjectDialog(project)}
            open={wb.openInspector}
            focusRequirement={focusRequirement}
            hoverRequirement={setHoverReq}
            onDragState={setDragging}
          />
        ))}
      </ProjectSort>
      {!rows.length && (
        <Blank
          title={filters.quick.length ? "没有匹配的 Task" : "还没有 Task"}
          description={filters.quick.length ? "清除筛选后查看全部项目。" : "新建第一条 Task，开始跟进执行。"}
          action={filters.quick.length ? "清除筛选" : "新建 Task"}
          onClick={filters.quick.length ? filters.clearFilters : () => void createTask()}
        />
      )}
    </div>
  )
}
