import { getCryoThresholds } from "./cryo"
import type { ArchivedTask, Board, BoardDivider, BoardTask, BoardView, Column, Stage, WorkNode } from "@remy/shared"
import { rows, type DB } from "../db"
import { cardFromRow, columns, inActiveProject, invalid, node, nodeRef, nodes, project, type CardRow } from "./model"

export function custom(db: DB, pid: string | null) {
  return !!pid && project(db, pid).boardMode === "custom"
}
export function matching(
  cols: Column[],
  stage: Stage,
  current?: string | null,
) {
  const assigned = cols.find((c) => c.id === current)
  return (
    assigned?.boundStages.includes(stage)
      ? assigned
      : (cols.find((c) => c.boundStages.includes(stage)) ?? assigned ?? cols[0])
  ).id
}
export function board(db: DB, view: BoardView): Board {
  if (view.track === "project" && ["all", "none"].includes(view.filter))
    invalid("请选择具体项目")
  const pid = ["all", "none"].includes(view.filter)
    ? null
    : project(db, view.filter).id
  if (
    view.requirementId &&
    node(db, view.requirementId).nodeKind !== "requirement"
  )
    invalid("请选择需求")
  const all = nodes(
    db,
    `n.node_kind='task' AND (?='all' OR n.project_id IS ?) AND (? IS NULL OR EXISTS (SELECT 1 FROM node_edges e WHERE e.target_node_id=n.id AND e.source_node_id=? AND e.relation='derive' AND e.is_visual_only=0))
   ORDER BY ` +
      (view.track === "project"
        ? "n.board_position"
        : "n.global_board_position") +
      ",n.id",
    view.filter,
    pid,
    view.requirementId ?? null,
    view.requirementId ?? null,
  )
  const lineage: Board["lineage"] = Object.fromEntries(
    all.map(({ id }) => [id, { requirement: null, origin: null, sourceCount: 0 }]),
  )
  const upstream = rows<
    Pick<WorkNode, "id" | "title" | "nodeKind" | "archivedAt"> & {
      taskId: string
      sourceId: string | null
      sourceTitle: string | null
      sourceKind: WorkNode["nodeKind"] | null
      sourceArchivedAt: string | null
      sourceCount: number
    }
  >(
    db,
    `SELECT d.target_node_id AS task_id, p.id, p.title, p.node_kind, p.archived_at,
       o.id AS source_id, o.title AS source_title, o.node_kind AS source_kind,
       o.archived_at AS source_archived_at,
       (SELECT count(*) FROM node_edges WHERE target_node_id=p.id AND relation='merge' AND is_visual_only=0) AS source_count
     FROM node_edges d JOIN nodes p ON p.id=d.source_node_id
     LEFT JOIN nodes o ON o.id=(
       SELECT e.source_node_id FROM node_edges e LEFT JOIN activity_events a ON a.id=e.activity_event_id
       WHERE e.target_node_id=p.id AND e.relation='merge' AND e.is_visual_only=0 ORDER BY a.rowid,e.rowid LIMIT 1
     )
     WHERE d.relation='derive' AND d.is_visual_only=0 AND d.target_node_id IN (SELECT value FROM json_each(?))`,
    JSON.stringify(all.map(({ id }) => id)),
  )
  for (const parent of upstream) {
    const ref = nodeRef({ ...parent, stage: null })
    if (ref.nodeKind === "requirement") {
      lineage[parent.taskId] = {
        requirement: ref,
        origin: parent.sourceId
          ? nodeRef({
              id: parent.sourceId,
              title: parent.sourceTitle!,
              nodeKind: parent.sourceKind!,
              archivedAt: parent.sourceArchivedAt,
              stage: null,
            })
          : null,
        sourceCount: parent.sourceCount,
      }
    } else if (ref.nodeKind === "idea" || ref.nodeKind === "proposal") {
      lineage[parent.taskId] = { requirement: null, origin: ref, sourceCount: 1 }
    }
  }
  const template = view.track === "project" && custom(db, pid) ? pid : null
  return {
    columns: columns(db, template),
    dividers: rows<BoardDivider>(db,
      `SELECT d.* FROM board_dividers d JOIN board_columns c ON c.id=d.column_id
       WHERE c.project_id IS ? AND (?='all' OR d.project_id IS ?) AND ${inActiveProject("d")}
       ORDER BY d.id`, template, view.filter, pid),
    // Every task is created with a main stream. nodes() adds its projected stage and attention.
    tasks: all as BoardTask[],
    archivedTasks: view.requirementId ? [] : rows<CardRow<ArchivedTask>>(db,
      `SELECT n.id,n.project_id,n.title,n.archived_at,n.icon,n.icon_color,
        n.mark_color,n.card_wash,n.border_width,n.border_color
       FROM nodes n WHERE n.node_kind='task' AND n.archived_at IS NOT NULL AND n.archive_source='archive'
         AND (?='all' OR n.project_id IS ?) AND ${inActiveProject("n")}
       ORDER BY n.archived_at DESC,n.archive_order DESC,n.id`, view.filter, pid).map(cardFromRow),
    stalledThresholdDays: getCryoThresholds(db).chilled,
    lineage,
  }
}
const activeTasks = `node_kind='task' AND archived_at IS NULL AND ${inActiveProject("nodes")}`

// Global order is canonical for inherited boards. Leave deleted projects' positions intact.
export function compact(db: DB) {
  db.exec(`WITH ordered AS MATERIALIZED (SELECT id,row_number() OVER(PARTITION BY global_board_column_id ORDER BY global_board_position,id)-1 AS pos FROM nodes WHERE ${activeTasks})
  UPDATE nodes SET global_board_position=ordered.pos FROM ordered WHERE nodes.id=ordered.id;
  UPDATE nodes SET board_column_id=global_board_column_id,board_position=global_board_position WHERE ${activeTasks} AND NOT EXISTS(SELECT 1 FROM projects p WHERE p.id=nodes.project_id AND p.board_mode='custom');
  WITH ordered AS MATERIALIZED (SELECT id,row_number() OVER(PARTITION BY project_id,board_column_id ORDER BY board_position,id)-1 AS pos FROM nodes WHERE ${activeTasks})
  UPDATE nodes SET board_position=ordered.pos FROM ordered WHERE nodes.id=ordered.id;`)
}
export function place(
  db: DB,
  task: WorkNode,
  track: "global" | "project",
  column: string,
  before?: string,
  after?: string,
) {
  const global = track === "global" || !custom(db, task.projectId)
  const col = global ? "global_board_column_id" : "board_column_id",
    pos = global ? "global_board_position" : "board_position"
  const list = rows<{ id: string }>(
    db,
    `SELECT id FROM nodes WHERE ${activeTasks} AND ${col}=? AND id!=? ORDER BY ${pos},id`,
    column,
    task.id,
  ).map((n) => n.id)
  const index = before
    ? list.indexOf(before)
    : after
      ? list.indexOf(after) + 1
      : list.length
  list.splice(index, 0, task.id)
  const update = db.prepare(`UPDATE nodes SET ${col}=?,${pos}=? WHERE id=?`)
  list.forEach((id, i) => update.run(column, i, id))
}
export function mapStage(db: DB, task: WorkNode, stage: Stage) {
  const global = matching(columns(db, null), stage, task.globalBoardColumnId)
  if (global !== task.globalBoardColumnId) place(db, task, "global", global)
  if (custom(db, task.projectId)) {
    const local = matching(
      columns(db, task.projectId),
      stage,
      task.boardColumnId,
    )
    if (local !== task.boardColumnId) place(db, task, "project", local)
  }
  compact(db)
}
export function nextPosition(
  db: DB,
  column: string,
  global: boolean,
  pid: string | null,
) {
  const query = global
    ? "global_board_column_id=?"
    : "board_column_id=? AND project_id IS ?"
  // A project deletion can leave gaps until the next reorder.
  const position = global ? "global_board_position" : "board_position"
  return Number(
    db
      .prepare(
        `SELECT coalesce(max(${position}),-1)+1 n FROM nodes WHERE ${activeTasks} AND ${query}`,
      )
      .get(...(global ? [column] : [column, pid]))!.n,
  )
}
