import type { Dispatch, SetStateAction } from "react"
import type { Board, BoardMove, BoardView, WorkNode } from "@remy/shared"
import type { KanbanCommitMeta } from "@/components/reui/kanban"
import { act, refresh, write } from "@/lib/api"
import { usePrompt } from "@/components/common"

export type Columns = Record<string, WorkNode[]>

/** Persists a finished kanban gesture; any refusal or failure restores the pre-drag columns. */
export function useBoardCommit({
  data,
  view,
  canEdit,
  setGroups,
}: {
  data: Board
  view: BoardView
  canEdit: boolean
  setGroups: Dispatch<SetStateAction<Columns>>
}) {
  const ask = usePrompt()
  return (next: Columns, meta: KanbanCommitMeta<WorkNode>) =>
    void act(async () => {
      const before = meta.previousValue
      try {
        if (meta.kind === "column") {
          if (!canEdit) {
            setGroups(before)
            return
          }
          const col = data.columns[0]
          await write("/board/columns/order", "PUT", {
            scope: col.scope,
            projectId: col.projectId,
            columnIds: Object.keys(next),
          })
          return
        }
        const id = String(meta.event.active.id),
          task = data.tasks.find((n) => n.id === id)!,
          dest = data.columns.find((c) => c.id === meta.overContainer)!,
          list = next[dest.id],
          i = list.findIndex((t) => t.id === id)
        const cmd: BoardMove = {
          view,
          taskId: id,
          fromColumnId: meta.activeContainer,
          toColumnId: dest.id,
          beforeTaskId: list[i + 1]?.id,
          afterTaskId: list[i - 1]?.id,
          expectedStageRevision: task.stageRevision!,
        }
        if (cmd.fromColumnId !== cmd.toColumnId && task.stage === "human_accept") {
          if (dest.boundStages.includes("completed")) {
            if (
              !(await ask({
                title: "验收并完成此 Task？",
                description: task.title,
                confirm: true,
                submit: "验收通过",
              }))
            ) {
              setGroups(before)
              return
            }
            cmd.action = "accept"
          } else if (
            dest.boundStages.includes("plan") ||
            dest.boundStages.includes("clarify")
          ) {
            const v = await ask({
              title: "退回 Plan",
              fields: [{ key: "reason", label: "退回原因", long: true }],
            })
            if (!v) {
              setGroups(before)
              return
            }
            cmd.action = "return"
            cmd.reason = v.reason
          }
        }
        await write("/board/moves", "POST", cmd)
      } catch (e) {
        setGroups(before)
        await refresh()
        throw e
      }
    })
}
