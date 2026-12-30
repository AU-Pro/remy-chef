import { useEffect, useRef, type Dispatch, type SetStateAction } from "react"
import type { DragEndEvent } from "@dnd-kit/core"
import type { Board, BoardMove, BoardView, Column, Stage } from "@remy/shared"
import type { KanbanCommitMeta } from "@/components/reui/kanban"
import { act, write } from "@/lib/api"
import { usePrompt } from "@/components/common"
import { useArchiveNode } from "@/features/inspector/node-actions"
import {
  cloneGroups, columnIdOf, groupTasks, insertHiddenNeighbors, matchesQuick, projectKeyOf,
  type BoardGroups, type QuickFilter,
} from "./board-matrix"

export type Columns = BoardGroups

export type BoardDragSnapshot = {
  taskId: string
  projectKey: string
  view: BoardView
  historyScope: string
  stage: Stage
  stageRevision: number
  columnIds: string[]
  boundStages: Record<string, Stage[]>
  fullGroups: BoardGroups
  quick: QuickFilter[]
}

export type BoardCommitOptions = {
  data: Board
  view: BoardView
  projectKey: string
  historyScope: string
  fullGroups: BoardGroups
  quick: QuickFilter[]
  canEdit: boolean
  setGroups: Dispatch<SetStateAction<BoardGroups>>
}

function sameList(a: string[], b: string[]) {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

function snapshotStale(
  snapshot: BoardDragSnapshot,
  data: Board,
  view: BoardView,
  from: string,
  to: string,
) {
  const task = data.tasks.find((item) => item.id === snapshot.taskId)
  if (!task) return true
  if ((task.projectId ?? "none") !== snapshot.projectKey) return true
  if (task.stage !== snapshot.stage || task.stageRevision !== snapshot.stageRevision) return true
  if (view.track !== snapshot.view.track || view.filter !== snapshot.view.filter ||
      view.requirementId !== snapshot.view.requirementId) return true
  if (columnIdOf(task, view.track) !== from || !snapshot.fullGroups[from]?.includes(task.id)) return true
  const columnIds = data.columns.map((column) => column.id)
  if (!sameList(columnIds, snapshot.columnIds)) return true
  if (data.columns.some((column) => !sameList(column.boundStages, snapshot.boundStages[column.id]))) return true
  // The rendered groups stay frozen during drag. Include hidden neighbors from the live board.
  const tasks = data.tasks.filter((item) => projectKeyOf(item) === snapshot.projectKey)
  const groups = groupTasks(tasks, data.columns, view.track)
  return !sameList(groups[from], snapshot.fullGroups[from]) || !sameList(groups[to], snapshot.fullGroups[to])
}

/** Restore from live data on refusal, including changes received while a prompt was open. */
export function useBoardCommit({
  data,
  view,
  projectKey,
  historyScope,
  fullGroups,
  quick,
  canEdit,
  setGroups,
}: BoardCommitOptions) {
  const ask = usePrompt()
  const archive = useArchiveNode(historyScope)
  const archiveDropId = "archive:" + projectKey
  const dragged = useRef(false)
  const snapshotRef = useRef<BoardDragSnapshot | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const latestRef = useRef({ data, view, projectKey, quick })
  latestRef.current = { data, view, projectKey, quick }

  const rebuildVisibleGroups = () => {
    if (!mountedRef.current) return
    const { data, view, projectKey, quick } = latestRef.current
    const visible = data.tasks.filter((task) =>
      projectKeyOf(task) === projectKey && matchesQuick(task, quick, data.stalledThresholdDays),
    )
    setGroups(groupTasks(visible, data.columns, view.track))
  }

  const capture = (taskId: string) => {
    dragged.current = true
    const task = data.tasks.find((item) => item.id === taskId)
    if (!task) return
    snapshotRef.current = {
      taskId,
      projectKey,
      view: { ...view },
      historyScope,
      stage: task.stage,
      stageRevision: task.stageRevision,
      columnIds: data.columns.map((column) => column.id),
      boundStages: Object.fromEntries(data.columns.map((column: Column) => [column.id, [...column.boundStages]])),
      fullGroups: cloneGroups(fullGroups),
      quick: [...quick],
    }
  }

  const clear = () => {
    snapshotRef.current = null
  }

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over?.id !== archiveDropId) return
    const snapshot = snapshotRef.current
    clear()
    rebuildVisibleGroups()
    const task = data.tasks.find((item) => item.id === active.id)
    if (task && snapshot?.taskId === task.id && projectKeyOf(task) === projectKey)
      void act(() => archive(task.id))
  }

  const commit = (next: Columns, meta: KanbanCommitMeta<string>) =>
    void act(async () => {
      // ReUI still commits the last previewed column after an external drop.
      if (meta.event.over?.id === archiveDropId) return
      if (!mountedRef.current) return
      const snapshot = snapshotRef.current
      try {
        if (meta.kind === "column") {
          if (!canEdit) return rebuildVisibleGroups()
          const col = data.columns[0]
          await write("/board/columns/order", "PUT", {
            scope: col.scope,
            projectId: col.projectId,
            columnIds: Object.keys(next),
          }, historyScope)
          return
        }
        if (!snapshot) return rebuildVisibleGroups()
        const checkCurrent = () => {
          const { data, view, quick } = latestRef.current
          if (!sameList(quick, snapshot.quick) ||
              snapshotStale(snapshot, data, view, meta.activeContainer, meta.overContainer))
            throw Error("看板已更新，请刷新后重新拖动")
        }
        checkCurrent()
        const live = latestRef.current
        const id = snapshot.taskId
        const task = live.data.tasks.find((item) => item.id === id)
        const dest = live.data.columns.find((column) => column.id === meta.overContainer)
        if (!task || !dest) return rebuildVisibleGroups()
        const placed = insertHiddenNeighbors({
          fullTarget: snapshot.fullGroups[dest.id] ?? [],
          visibleTarget: next[dest.id] ?? [],
          taskId: id,
        })
        const moveView: BoardView = snapshot.view.track === "global" && !snapshot.view.requirementId
          ? { track: "global", filter: snapshot.projectKey }
          : snapshot.view
        const cmd: BoardMove = {
          view: moveView,
          taskId: id,
          fromColumnId: meta.activeContainer,
          toColumnId: dest.id,
          beforeTaskId: placed.beforeTaskId,
          afterTaskId: placed.afterTaskId,
          expectedStageRevision: snapshot.stageRevision,
        }
        if (cmd.fromColumnId !== cmd.toColumnId && dest.boundStages.includes("completed") &&
            task.stage !== "human_accept" && task.stage !== "completed") {
          const confirmed = await ask({
            title: "直接完成此 Task？",
            description: task.title + "。只记录本次完成，不补记中间阶段或人工验收。",
            confirm: true,
            submit: "直接完成",
          })
          if (!mountedRef.current) return
          if (!confirmed) return rebuildVisibleGroups()
          checkCurrent()
          cmd.action = "complete"
        } else if (cmd.fromColumnId !== cmd.toColumnId && task.stage === "human_accept") {
          const accept = dest.boundStages.includes("completed")
          if (accept || dest.boundStages.includes("plan") || dest.boundStages.includes("clarify")) {
            const answer = await ask(accept
              ? {
                title: "验收并完成此 Task？",
                description: task.title,
                confirm: true,
                submit: "验收通过",
              }
              : {
                title: "退回 Plan",
                fields: [{ key: "reason", label: "退回原因", long: true }],
              })
            if (!mountedRef.current) return
            if (!answer) return rebuildVisibleGroups()
            checkCurrent()
            cmd.action = accept ? "accept" : "return"
            if (!accept) cmd.reason = answer.reason
          }
        }
        await write("/board/moves", "POST", cmd, snapshot.historyScope)
      } catch (error) {
        rebuildVisibleGroups()
        throw error
      } finally {
        clear()
      }
    })

  // After Escape the pointer can still be down. Its release is not a card click.
  const dragEvents = {
    onPointerDownCapture: () => { dragged.current = false },
    onClickCapture: (event: React.MouseEvent) => {
      if (dragged.current && event.detail > 0) event.stopPropagation()
    },
  }
  return { commit, capture, clear, snapshotRef, dragEvents, onDragEnd, archiveDropId }
}
