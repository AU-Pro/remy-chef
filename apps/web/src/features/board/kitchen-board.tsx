import { useEffect, useRef, useState } from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { kindIcons } from "@/components/node-meta"
import { NewTaskIcon } from "@/components/scenes/rubber-hose-icons"
import { cn } from "cn"
import {
  ColumnType,
  stageNames,
  stages,
  type Board,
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

const typeLabels = ["待办", "进行", "审核", "完成", "自定义"]


type Mini = { requirementId: string; filter: string; completed?: WorkNode }

/** 后厨看板. With `mini`, renders only the requirement's child Tasks for the execution window. */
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
  const scope =
    track === "project" && project?.boardMode === "custom"
      ? { scope: "project" as const, projectId: project.id }
      : { scope: "global" as const, projectId: null }
  const canEdit =
    !mini && (track === "global" || project?.boardMode === "custom")

  const createTask = () =>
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
                value: project?.id ?? (wb.space === "none" ? "none" : wb.space),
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
    // The cached board can predate an edit on the canvas. Wait for the fresh lineage.
    if (focusId && q.isSuccess && !q.isFetching && !focus) setBoardFocus(null)
  }, [focusId, q.isSuccess, q.isFetching, focus, setBoardFocus])
  const alert = reveal(reduced, { y: -4 })

  const body = q.error ? (
    <div className="max-w-md">
      <Failure error={q.error} retry={q.refetch} />
    </div>
  ) : !q.data ? (
    <BoardSkeleton mini={!!mini} />
  ) : (
    <BoardContent
      data={q.data}
      view={view}
      mini={!!mini}
      canEdit={canEdit}
      dimFor={focus?.id ?? null}
      edit={edit}
      remove={remove}
      add={mini?.completed ? undefined : createTask}
      emptyAction={
        mini?.completed
          ? { label: "查看需求", run: () => wb.openInspector(mini.completed!) }
          : { label: mini ? "新增子 Task" : "新建 Task", run: createTask }
      }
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
            onClick={createTask}
          >
            <NewTaskIcon />
            新增子 Task
          </Button>
        )}
        <div className="board-scroll flex min-h-0 flex-col overflow-auto overscroll-x-contain">{body}</div>
      </div>
    )

  return (
    <section
      aria-label="后厨看板"
      className="flex h-full min-h-0 flex-col gap-3 pt-(--header-h) pb-4"
    >
      <div className="@container flex flex-col gap-3 pr-(--inset-r) pl-(--inset-l)">
        <BoardToolbar
          data={q.data}
          canEdit={canEdit}
          createTask={() => void createTask()}
          addColumn={() => void edit()}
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
                    onClick={() => wb.locateOnCanvas(focus)}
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
        data-board-scroll
        className="board-scroll mr-(--inset-r) ml-(--inset-l) flex min-h-0 flex-1 flex-col overflow-auto overscroll-x-contain"
        onClick={({ target, currentTarget }) => {
          if (!(target instanceof Element) || !currentTarget.contains(target)) return
          if (target.closest("[data-slot=kanban-item], button, a, [data-dragging=true]")) return
          wb.setBoardFocus(null)
        }}
      >
        {body}
      </div>
    </section>
  )
}

function BoardSkeleton({ mini }: { mini: boolean }) {
  return (
    <div
      role="status"
      aria-label="正在载入后厨看板"
      className="flex w-max gap-3"
    >
      {Array.from({ length: mini ? 3 : 5 }, (_, i) => (
        <Frame key={i} spacing="sm" className={mini ? "w-56" : "w-81"}>
          <FrameHeader>
            <Skeleton className="h-5 w-24" />
          </FrameHeader>
          <FramePanel fit className="flex flex-col gap-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-1 w-full" />
          </FramePanel>
        </Frame>
      ))}
    </div>
  )
}

function BoardContent({
  data,
  view,
  mini,
  canEdit,
  dimFor,
  edit,
  remove,
  add,
  emptyAction,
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
}) {
  const wb = useWorkbench()
  const grouped = () =>
    Object.fromEntries(
      data.columns.map((c) => [
        c.id,
        data.tasks.filter(
          (n) =>
            (view.track === "global"
              ? n.globalBoardColumnId
              : n.boardColumnId) === c.id,
        ).map((n) => n.id),
      ]),
    )
  const tasksById = new Map(data.tasks.map((n) => [n.id, n]))
  const [groups, setGroups] = useState<Columns>(grouped)
  const [drag, setDrag] = useState<{ scrollTop: number } | null>(null)
  const dragged = useRef(false)
  const { highlight, transfer } = wb
  const zoom = mini ? 1 : wb.boardZoom / 100
  // TaskCard has scrolled the highlighted lane into view by this point.
  useEffect(() => {
    if (!mini && highlight) transfer.forTask("board", highlight.id)?.ready()
  }, [mini, highlight, transfer, groups])
  useEffect(() => setGroups(grouped()), [data, view.track])
  const commit = useBoardCommit({ data, view, canEdit, setGroups })
  return (
    <>
      {/* Columns stretch to the tallest lane, capped by the board viewport. */}
      <Kanban
        className={cn("pointer-events-none flex min-h-0 w-max flex-col", !mini && "flex-1")}
        style={{ zoom }}
        value={groups}
        onValueChange={setGroups}
        onValueCommit={commit}
        getItemValue={(id) => id}
        restoreOnCancel
        onPointerDownCapture={() => { dragged.current = false }}
        onClickCapture={(event) => {
          // After Escape the pointer can still be down. Its release isn't a card click.
          if (dragged.current && event.detail > 0) event.stopPropagation()
        }}
        onDragStart={({ activatorEvent }) => {
          dragged.current = true
          const source = activatorEvent.target
          const list = source instanceof Element ? source.closest(".board-lane")?.querySelector(".lane") : null
          setDrag({ scrollTop: list?.scrollTop ?? 0 })
        }}
        onDragEnd={() => setDrag(null)}
        onDragCancel={() => setDrag(null)}
      >
        <KanbanBoard
          className={cn("flex min-h-0 w-max", mini ? "gap-2" : "gap-4 pb-2")}
        >
          {Object.entries(groups).map(([id, tasks]) => {
            const c = data.columns.find((k) => k.id === id)
            if (!c) return null
            return (
              <BoardLane
                key={id}
                column={c}
                count={tasks.length}
                mini={mini}
                canEdit={canEdit}
                edit={edit}
                remove={remove}
                add={add}
              >
                {tasks.map((taskId) => {
                  const n = tasksById.get(taskId)
                  if (!n) return null
                  const dimmed = !!dimFor && data.lineage[n.id]?.requirement?.id !== dimFor
                  return (
                    <KanbanItem
                      value={n.id}
                      key={n.id}
                      data-dimmed={dimmed || undefined}
                      tabIndex={-1}
                    >
                      <TaskCard
                        n={n}
                        dimmed={dimmed}
                        laneColor={c.colorToken}
                        isDragging={!!drag}
                        highlight={highlight}
                        open={wb.openInspector}
                      />
                    </KanbanItem>
                  )
                })}
              </BoardLane>
            )
          })}
        </KanbanBoard>
        {/* DragOverlay lives in document.body. Its fixed box already uses screen
            coordinates, so only its contents should inherit the board zoom. */}
        <KanbanOverlay>
          {({ value, variant }) => {
            const column = data.columns.find((c) => variant === "column" ? c.id === value : groups[c.id]?.includes(String(value)))
            if (!column) return null
            if (variant === "column") {
              const cards = groups[column.id] ?? []
              return (
                <div style={{ zoom }} className="h-full">
                  <BoardLane preview previewScrollTop={drag?.scrollTop} column={column} count={cards.length}
                    mini={mini} canEdit={canEdit} edit={edit} remove={remove} add={add}>
                    {cards.map((id) => {
                      const task = tasksById.get(id)
                      return task && <TaskCard key={id} preview n={task} laneColor={column.colorToken}
                        isDragging highlight={null} />
                    })}
                  </BoardLane>
                </div>
              )
            }
            const task = tasksById.get(String(value))
            return task && (
              <div style={{ zoom }}>
                <TaskCard preview n={task} laneColor={column.colorToken} isDragging highlight={null} />
              </div>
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
