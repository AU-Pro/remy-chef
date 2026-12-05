import { useEffect, useState } from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { Layers, Plus } from "lucide-react"
import { cn } from "cn"
import {
  ColumnType,
  ColorToken,
  stageNames,
  stages,
  type Board,
  type BoardView,
  type Column,
  type WorkNode,
} from "@remy/shared"
import { act, useResource, write } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Frame, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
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
import { BoardToolbar } from "./board-toolbar"
import { BoardLane } from "./board-lane"
import { TaskCard } from "./task-card"
import { useBoardCommit, type Columns } from "./use-board-commit"

const typeLabels = ["待办", "进行", "审核", "完成", "自定义"]
const colorLabels = ["中性", "品牌紫", "信息", "提醒", "成功", "警示"]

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
  const [hoverReq, setHoverReq] = useState<string | null>(null)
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
            options: ColorToken.options.map((t, i) => [t, colorLabels[i]]),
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
  const focusTitle =
    focusId &&
    (q.data &&
      Object.values(q.data.lineage).find((l) => l.requirement?.id === focusId)
        ?.requirement?.title)
  const focusCount = q.data
    ? q.data.tasks.filter((t) => q.data.lineage[t.id]?.requirement?.id === focusId)
        .length
    : 0
  const focusProject =
    q.data?.tasks.find((t) => q.data.lineage[t.id]?.requirement?.id === focusId)
      ?.projectId ?? null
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
      dimFor={hoverReq ?? focusId}
      edit={edit}
      remove={remove}
      add={mini?.completed ? undefined : createTask}
      emptyAction={
        mini?.completed
          ? { label: "查看需求", run: () => wb.openInspector(mini.completed!) }
          : { label: mini ? "新增子 Task" : "新建 Task", run: createTask }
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
            onClick={createTask}
          >
            <Plus />
            新增子 Task
          </Button>
        )}
        <div className="min-h-0 overflow-auto overscroll-x-contain">{body}</div>
      </div>
    )

  return (
    <section
      aria-label="后厨看板"
      className="flex h-full min-h-0 flex-col gap-3 pt-(--header-h) pb-4"
    >
      <div className="flex flex-col gap-3 pr-(--inset-r) pl-(--inset-l)">
        <BoardToolbar
          data={q.data}
          canEdit={canEdit}
          createTask={() => void createTask()}
          addColumn={() => void edit()}
        />
        <AnimatePresence initial={false}>
          {focusId && (
            <motion.div key="focus" {...alert}>
              <Alert variant="info">
                <Layers />
                <AlertTitle className="text-foreground">
                  正在聚焦：{focusTitle ?? "所选需求"}
                  <span className="text-muted-foreground tabular-nums">
                    {" "}
                    · {focusCount} 个子 Task
                  </span>
                </AlertTitle>
                <AlertAction className="flex gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      wb.locateOnCanvas({ id: focusId, projectId: focusProject })
                    }
                  >
                    回菜单设计台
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
      <div className="mr-(--inset-r) ml-(--inset-l) min-h-0 flex-1 overflow-auto overscroll-x-contain">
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
        <Frame key={i} spacing="sm" className={mini ? "w-56" : "w-72"}>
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
  const grouped = () =>
    Object.fromEntries(
      data.columns.map((c) => [
        c.id,
        data.tasks.filter(
          (n) =>
            (view.track === "global"
              ? n.globalBoardColumnId
              : n.boardColumnId) === c.id,
        ),
      ]),
    )
  const [groups, setGroups] = useState<Columns>(grouped)
  const [drag, setDrag] = useState(false)
  useEffect(() => setGroups(grouped()), [data, view.track])
  const commit = useBoardCommit({ data, view, canEdit, setGroups })
  const focusRequirement = (id: string) => {
    if (mini) return
    wb.setBoardFocus(id)
    setHoverReq(null)
  }
  return (
    <>
      <Kanban
        value={groups}
        onValueChange={setGroups}
        onValueCommit={commit}
        getItemValue={(n) => n.id}
        restoreOnCancel
        onDragStart={() => {
          setDrag(true)
          setHoverReq(null)
        }}
        onDragEnd={() => setDrag(false)}
        onDragCancel={() => setDrag(false)}
      >
        <KanbanBoard
          className={cn("flex w-max items-start", mini ? "gap-2" : "gap-3 pb-2")}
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
                {tasks.map((n) => {
                  const lineage = data.lineage[n.id]
                  const dimmed =
                    !!dimFor && lineage?.requirement?.id !== dimFor
                  return (
                    <KanbanItem
                      value={n.id}
                      key={n.id}
                      data-dimmed={dimmed || undefined}
                      render={<FramePanel fit />}
                      className="transition-opacity duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] data-dimmed:opacity-40 motion-reduce:transition-none"
                    >
                      <TaskCard
                        n={n}
                        lineage={lineage}
                        isDragging={drag}
                        highlight={wb.highlight}
                        open={wb.openInspector}
                        locate={
                          mini
                            ? undefined
                            : (t) =>
                                wb.locateOnCanvas({
                                  id: t.id,
                                  projectId: t.projectId,
                                })
                        }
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
          {({ value, variant }) =>
            variant === "column" ? (
              <Frame spacing="sm" className="w-72">
                <FrameHeader>
                  <FrameTitle>
                    {data.columns.find((c) => c.id === value)?.name}
                  </FrameTitle>
                </FrameHeader>
              </Frame>
            ) : (
              <Frame spacing="sm" variant="ghost" dense className="w-64 bg-transparent">
                <FramePanel className="text-sm font-medium">
                  {data.tasks.find((n) => n.id === value)?.title}
                </FramePanel>
              </Frame>
            )
          }
        </KanbanOverlay>
      </Kanban>
      {mini && !data.tasks.length && (
        <Blank
          mascot={false}
          title="这里还没有子 Task"
          description={
            emptyAction.label === "查看需求"
              ? "此需求已关闭新增子项入口。"
              : "派生第一条子 Task，开始跟进执行。"
          }
          action={emptyAction.label}
          onClick={emptyAction.run}
        />
      )}
    </>
  )
}
