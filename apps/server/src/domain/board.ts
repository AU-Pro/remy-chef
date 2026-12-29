import * as S from "@remy/shared"
import type { z } from "zod"
import { now, patch, run } from "../db"
import {
  columns,
  conflict,
  inActiveProject,
  invalid,
  missing,
  node,
  project,
  stale,
  type Context,
} from "./model"
import { board, compact, place } from "./placement"
import { transition, type TransitionAction } from "./stages"

export function createDivider(c: Context, v: z.infer<typeof S.boardDividerCreate>): S.BoardDivider {
  const task = node(c.db, v.afterTaskId)
  if (task.nodeKind !== "task" || task.projectId !== v.projectId ||
      (v.columnId !== task.globalBoardColumnId && v.columnId !== task.boardColumnId))
    conflict("Task 已离开当前项目行或泳道")
  const id = c.newId("divider")
  const added = run(c.db,
    `INSERT INTO board_dividers(id,project_id,column_id,after_task_id) VALUES(?,?,?,?)
     ON CONFLICT(column_id,after_task_id) DO NOTHING`, id, v.projectId, v.columnId, v.afterTaskId)
  if (!added.changes) conflict("该位置已有挡板")
  return { id, ...v }
}

export function removeDivider(c: Context, id: string) {
  if (!run(c.db, `DELETE FROM board_dividers WHERE id=? AND ${inActiveProject("board_dividers")}`, id).changes)
    missing("挡板不存在")
  return { id }
}

function scope(
  c: Context,
  v: { scope: "project" | "global"; projectId?: string | null },
) {
  if ((v.scope === "project") !== !!v.projectId)
    invalid("项目列需要指定项目，全局列不指定项目")
  if (v.projectId && project(c.db, v.projectId).boardMode !== "custom")
    conflict("请先启用项目自定义模板")
  return v.projectId ?? null
}
function editableColumn(c: Context, id: string) {
  const row =
    c.db.prepare("SELECT project_id FROM board_columns WHERE id=?").get(id) ??
    missing("列不存在")
  const pid = row.project_id as string | null
  scope(c, { scope: pid ? "project" : "global", projectId: pid })
  return columns(c.db, pid).find((col) => col.id === id)!
}
export function createColumn(c: Context, v: z.infer<typeof S.columnCreate>) {
  const pid = scope(c, v),
    id = c.newId("column")
  run(
    c.db,
    `INSERT INTO board_columns(id,scope,project_id,name,subtitle,column_type,color_token,bound_stages_json,position,updated_by)
   VALUES(?,?,?,?,?,?,?,?,(SELECT count(*) FROM board_columns WHERE project_id IS ?),?)`,
    id,
    v.scope,
    pid,
    v.name,
    v.subtitle ?? null,
    v.columnType,
    v.colorToken,
    JSON.stringify(v.boundStages),
    pid,
    c.actor.actorKind === "human" ? "human" : "agent",
  )
  return { id }
}
export function updateColumn(
  c: Context,
  id: string,
  v: z.infer<typeof S.columnPatch>,
) {
  editableColumn(c, id)
  patch(c.db, "board_columns", id, {
    name: v.name,
    subtitle: v.subtitle,
    column_type: v.columnType,
    color_token: v.colorToken,
    bound_stages_json: v.boundStages
      ? JSON.stringify(v.boundStages)
      : undefined,
    updated_at: now(),
    updated_by: c.actor.actorKind === "human" ? "human" : "agent",
  })
  return { id }
}
export function reorder(c: Context, v: z.infer<typeof S.columnOrder>) {
  const pool = columns(c.db, scope(c, v))
  if (
    pool.length !== v.columnIds.length ||
    pool.some((col) => !v.columnIds.includes(col.id))
  )
    conflict("列列表已变化，请刷新")
  v.columnIds.forEach((id, position) =>
    patch(c.db, "board_columns", id, {
      position,
      updated_at: now(),
      updated_by: c.actor.actorKind === "human" ? "human" : "agent",
    }),
  )
  return v
}
export function removeColumn(
  c: Context,
  id: string,
  v: z.infer<typeof S.columnDelete>,
) {
  const col = editableColumn(c, id),
    remaining = columns(c.db, col.projectId ?? null).filter((k) => k.id !== id)
  if (!remaining.length) conflict("至少保留一列")
  if (col.activeCount && !v.replacementColumnId)
    conflict("请选择承接现有 Task 的列", {
      active: col.activeCount,
      archived: col.archivedCount,
    })
  const target = v.replacementColumnId ?? remaining[0].id
  if (!remaining.some((k) => k.id === target))
    conflict("承接列必须在同一模板内")
  // Include deleted projects here only. Both foreign keys must still point to
  // valid columns on restore, even when the removed lane looked empty.
  for (const [colKey, posKey] of [
    ["global_board_column_id", "global_board_position"],
    ["board_column_id", "board_position"],
  ]) {
    run(
      c.db,
      `UPDATE nodes SET ${colKey}=?,${posKey}=${posKey}+(SELECT coalesce(max(${posKey}),-1)+1 FROM nodes WHERE ${colKey}=?) WHERE ${colKey}=?`,
      target,
      target,
      id,
    )
  }
  run(c.db, "DELETE FROM board_columns WHERE id=?", id)
  reorder(c, {
    scope: col.scope,
    projectId: col.projectId,
    columnIds: remaining.map((k) => k.id),
  })
  compact(c.db)
  return {
    id,
    replacementColumnId: target,
    active: col.activeCount,
    archived: col.archivedCount,
  }
}
export function changeMode(c: Context, id: string, mode: "global" | "custom") {
  const p = project(c.db, id)
  if (p.boardMode === mode) return p
  patch(c.db, "projects", id, { board_mode: mode, updated_at: now() })
  if (mode === "custom") {
    for (const col of columns(c.db, null)) {
      const local = createColumn(c, { ...col, scope: "project", projectId: id })
      run(
        c.db,
        "UPDATE nodes SET board_column_id=? WHERE project_id=? AND global_board_column_id=?",
        local.id,
        id,
        col.id,
      )
    }
  } else {
    run(
      c.db,
      "UPDATE nodes SET board_column_id=global_board_column_id,board_position=global_board_position WHERE project_id=?",
      id,
    )
    run(c.db, "DELETE FROM board_columns WHERE project_id=?", id)
  }
  compact(c.db)
  return project(c.db, id)
}
export function move(c: Context, v: S.BoardMove) {
  const data = board(c.db, v.view),
    task =
      data.tasks.find((n) => n.id === v.taskId) ?? conflict("Task 已离开此视图")
  if (task.stageRevision !== v.expectedStageRevision) stale(task)
  const columnKey =
    v.view.track === "global" ? "globalBoardColumnId" : "boardColumnId"
  const target =
    data.columns.find((col) => col.id === v.toColumnId) ??
    conflict("目标列已变化")
  if (task[columnKey] !== v.fromColumnId) conflict("卡片已经移动")
  const visible = data.tasks
    .filter((t) => t.id !== task.id && t[columnKey] === target.id)
    .map((t) => t.id)
  const before = v.beforeTaskId ? visible.indexOf(v.beforeTaskId) : -1,
    after = v.afterTaskId ? visible.indexOf(v.afterTaskId) : -1
  if (
    (v.beforeTaskId && before < 0) ||
    (v.afterTaskId && after < 0) ||
    (before >= 0 && after >= 0 && before !== after + 1) ||
    (v.beforeTaskId && !v.afterTaskId && before !== 0) ||
    (v.afterTaskId && !v.beforeTaskId && after !== visible.length - 1)
  )
    conflict("相邻卡片已变化，请刷新")
  const bound = target.boundStages
  if (v.fromColumnId !== target.id && bound.length) {
    let action: TransitionAction | undefined
    let toStage: S.Stage | undefined
    if (bound.includes("completed") && task.stage !== "completed") {
      if (v.action === "complete") action = "complete"
      else if (v.action === "accept" && task.stage === "human_accept") action = "accept"
      else conflict("请确认直接完成，或在人工验收阶段验收通过")
      toStage = "completed"
    } else if (
      task.stage === "human_accept" &&
      (bound.includes("plan") || bound.includes("clarify"))
    ) {
      if (v.action !== "return") conflict("退回需要填写原因")
      action = "return"
      toStage = "plan"
    } else if (!bound.includes(task.stage!)) {
      toStage = bound[0]
      action = S.stages.indexOf(toStage) < S.stages.indexOf(task.stage!) ? "moveBack" : "advance"
    }
    if (v.action && action !== v.action) conflict("操作与目标阶段不一致")
    if (action && c.actor.actorKind === "agent")
      conflict("请使用 remy_report_stage 回报阶段，卡片将自动移到对应列")
    if (action) {
      const updated = transition(
        c,
        task.streamId!,
        {
          action,
          toStage,
          reason: v.reason,
          expectedStageRevision: v.expectedStageRevision,
        },
        "board",
      )
      if (!bound.includes(updated.stage!))
        conflict("仍有必需批次停留在前一阶段，请先在「T3 批次」推进该批次")
    }
  } else if (v.action) conflict("布局调整不接受阶段命令")
  place(c.db, task, v.view.track, target.id, v.beforeTaskId, v.afterTaskId)
  compact(c.db)
  return node(c.db, task.id)
}
