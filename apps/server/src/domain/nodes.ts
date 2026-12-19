import * as S from "@remy/shared"
import type { z } from "zod"
import { now, patch, rows, run, type DB } from "../db"
import {
  allNodes,
  columns,
  conflict,
  event,
  invalid,
  missing,
  node,
  nodes,
  project,
  recordEdge,
  stale,
  type Context,
} from "./model"
import { compact, custom, matching, nextPosition } from "./placement"
import { writeHistory } from "./stages"
import { cryoNode } from "./cryo"

export function createNode(c: Context, input: z.input<typeof S.nodeCreate>) {
  const {
    projectId = null,
    nodeKind,
    title,
    bodyMd = "",
    x = 80,
    y = 100,
    importance = 0,
    urgency = 0,
    targetVersion = null,
    cardColor = null,
  } = input
  if (projectId) project(c.db, projectId)
  const id = c.newId("node"),
    task = nodeKind === "task"
  if (!task && cardColor !== null) invalid("仅 Task 可以设置卡片颜色")
  const global = task ? matching(columns(c.db, null), "clarify") : null
  const local =
    task && custom(c.db, projectId)
      ? matching(columns(c.db, projectId), "clarify")
      : global
  run(
    c.db,
    `INSERT INTO nodes(id,project_id,node_kind,title,body_md,x,y,importance,urgency,target_version,card_color,board_column_id,board_position,global_board_column_id,global_board_position) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    projectId,
    nodeKind,
    title,
    bodyMd,
    x,
    y,
    importance,
    urgency,
    targetVersion,
    cardColor,
    local,
    local ? nextPosition(c.db, local, false, projectId) : null,
    global,
    global ? nextPosition(c.db, global, true, null) : null,
  )
  if (task) {
    run(
      c.db,
      "INSERT INTO task_work_streams(id,task_node_id,kind,title,position,required,stage) VALUES(?,?,'main','主线',0,1,'clarify')",
      c.newId("stream"),
      id,
    )
    writeHistory(c, node(c.db, id), null, "entered", null)
  } else event(c, "node.created", id)
  return node(c.db, id)
}
export function updateNode(
  c: Context,
  id: string,
  v: z.infer<typeof S.nodePatch>,
) {
  const current = node(c.db, id),
    editing = v.title !== undefined || v.bodyMd !== undefined
  if (v.expectedBodyRevision !== undefined && current.bodyRevision !== v.expectedBodyRevision) stale(current)
  if (current.nodeKind !== "task" && v.cardColor != null) invalid("仅 Task 可以设置卡片颜色")
  patch(c.db, "nodes", id, {
    title: v.title,
    body_md: v.bodyMd,
    body_revision: editing ? current.bodyRevision + 1 : undefined,
    last_progress_at: editing ? now() : undefined,
    importance: v.importance,
    urgency: v.urgency,
    target_version: v.targetVersion,
    card_color: v.cardColor,
    updated_at: now(),
  })
  if (v.cardColor === undefined || editing || v.importance !== undefined || v.urgency !== undefined || v.targetVersion !== undefined)
    event(c, "node.edited", id)
  return node(c.db, id)
}
export function duplicate(c: Context, id: string) {
  const n = node(c.db, id)
  return createNode(c, {
    ...n,
    title: n.title + "（副本）",
    x: n.x + 48,
    y: n.y + 48,
  })
}
export function archive(c: Context, id: string) {
  if (c.actor.actorKind !== "human") conflict("归档需要人工确认")
  const n = node(c.db, id)
  run(
    c.db,
    "UPDATE nodes SET archived_at=?,updated_at=? WHERE id=?",
    now(),
    now(),
    id,
  )
  if (n.nodeKind === "task") compact(c.db)
  event(c, "node.archived", id)
  return { id }
}
function source(db: DB, id: string) {
  const n = node(db, id)
  if (!["idea", "proposal"].includes(n.nodeKind) || n.status !== "open")
    conflict("仅可操作开放的议题或提案")
  return n
}
function availableY(db: DB, projectId: string | null, x: number, y: number) {
  const occupied = rows<{ y: number }>(db,
    "SELECT y FROM nodes WHERE project_id IS ? AND archived_at IS NULL AND abs(x - ?) < ?",
    projectId, x, S.CARD_WIDTH,
  )
  return S.availableCardY(y, occupied)
}

export function merge(c: Context, v: z.infer<typeof S.merge>) {
  if (c.actor.actorKind !== "human") conflict("正式合并需要人工确认")
  const sources = v.sourceIds.map((id) => source(c.db, id)),
    first = sources[0]
  if (sources.some((n) => n.projectId !== first.projectId))
    conflict("请在同一空间选择来源")
  const positions = rows<{ x: number; y: number }>(c.db,
    "SELECT x,y FROM nodes WHERE project_id IS ? AND archived_at IS NULL", first.projectId,
  )
  const req = createNode(c, {
    projectId: first.projectId,
    nodeKind: "requirement",
    title: v.title,
    bodyMd: sources
      .map((n) => "## " + n.title + "\n\n" + n.bodyMd)
      .join("\n\n"),
    ...S.mergePosition(sources, positions),
  })
  for (const n of sources) {
    recordEdge(c, n.id, req.id, "merge")
    run(c.db, "UPDATE nodes SET status='merged' WHERE id=?", n.id)
  }
  return req
}
export function split(c: Context, v: z.infer<typeof S.split>) {
  const n = source(c.db, v.sourceId)
  const x = n.x + S.CARD_WIDTH + 40
  return {
    children: v.children.map((child, i) => {
      const result = createNode(c, {
        ...child,
        projectId: n.projectId,
        nodeKind: child.nodeKind ?? "proposal",
        x,
        y: availableY(c.db, n.projectId, x, n.y + i * S.CARD_ROW_HEIGHT),
      })
      recordEdge(c, n.id, result.id, "split")
      return result
    }),
  }
}
export function derive(
  c: Context,
  id: string,
  v: z.infer<typeof S.content>,
  requirement: boolean,
) {
  const n = requirement ? node(c.db, id) : source(c.db, id)
  if (requirement && n.nodeKind !== "requirement") invalid("请选择需求")
  if (n.status !== "open") conflict("当前状态不能新增子 Task")
  const x = n.x + S.CARD_WIDTH + 40
  const result = createNode(c, {
    ...v,
    nodeKind: "task",
    projectId: n.projectId,
    x,
    y: availableY(c.db, n.projectId, x, n.y),
  })
  recordEdge(c, n.id, result.id, "derive")
  return result
}
export function freeze(c: Context, ids: string[], thaw: boolean) {
  if (c.actor.actorKind !== "human") conflict("冻结和解冻需要人工确认")
  for (const id of ids) {
    const n = cryoNode(c.db, id)
    const frozen = n.status === "snoozed" && n.cryoOverride === "frozen"
    const cooled = n.status === "open" && n.level !== "dry"
    if (thaw ? !frozen && !cooled : n.status !== "open")
      conflict("所选节点的状态不允许此次操作")
    run(
      c.db,
      "UPDATE nodes SET status=?,cryo_override=?,updated_at=? WHERE id=?",
      thaw ? "open" : "snoozed",
      thaw ? "thawed" : "frozen",
      now(),
      id,
    )
    event(c, thaw ? "node.thawed" : "node.frozen", id)
  }
  return { nodeIds: ids }
}
function children(db: DB, id: string) {
  return nodes(
    db,
    "n.node_kind='task' AND n.id IN (SELECT target_node_id FROM node_edges WHERE source_node_id=? AND relation='derive' AND is_visual_only=0) ORDER BY n.created_at,n.id",
    id,
  )
}
function sources(db: DB, id: string) {
  return rows<{ sourceNodeId: string }>(
    db,
    "SELECT source_node_id FROM node_edges WHERE target_node_id=? AND relation='merge' AND is_visual_only=0 ORDER BY rowid",
    id,
  ).flatMap((e) => allNodes(db, "n.id=?", e.sourceNodeId))
}
export function detail(db: DB, id: string): S.Detail {
  return nodeDetail(db, node(db, id))
}
function nodeDetail(db: DB, n: S.WorkNode): S.Detail {
  const id = n.id,
    src = sources(db, id),
    kids = children(db, id)
  return {
    node: n,
    sources: src,
    children: kids,
    sourceCount: src.length,
    canComplete:
      !n.archivedAt &&
      n.nodeKind === "requirement" &&
      n.status === "open" &&
      kids.length > 0 &&
      kids.every((k) => k.status === "completed"),
  }
}
export function complete(c: Context, id: string) {
  const d = detail(c.db, id)
  if (c.actor.actorKind !== "human" || !d.canComplete)
    conflict("至少一条活动子 Task 且全部通过人工验收后，才能完结需求")
  const clock = now()
  for (const n of [d.node, ...d.sources]) {
    run(
      c.db,
      "UPDATE nodes SET status='completed',completed_at=?,last_progress_at=?,updated_at=? WHERE id=?",
      clock,
      clock,
      clock,
      n.id,
    )
    event(c, "requirement.completed", n.id, { requirementId: id })
  }
  return {
    completedRequirementId: id,
    completedSourceIds: d.sources.map((n) => n.id),
  }
}
export function processDetail(db: DB, id: string): S.Process {
  const task = node(db, id)
  if (!task.streamId) return missing("Task 主线不存在")
  const origin = allNodes(
    db,
    "n.id IN(SELECT source_node_id FROM node_edges WHERE target_node_id=? AND relation='derive' AND is_visual_only=0)",
    id,
  )[0]
  const parent =
    origin?.nodeKind === "requirement" ? nodeDetail(db, origin) : null
  return {
    node: task,
    mainStream: rows<S.MainStream>(
      db,
      "SELECT * FROM task_work_streams WHERE id=?",
      task.streamId,
    )[0],
    parent: parent?.node ?? null,
    sources: parent ? parent.sources : origin ? [origin] : [],
    parentCanComplete: parent?.canComplete ?? false,
    history: rows(
      db,
      "SELECT round_no,stage_revision,from_stage,to_stage,action,summary,created_at FROM stage_history WHERE stream_id=? ORDER BY stage_revision",
      task.streamId,
    ),
    events: rows(
      db,
      "SELECT id,type,actor_id,occurred_at,payload_json FROM activity_events WHERE node_id=? OR stream_id=? ORDER BY recorded_at DESC,rowid DESC",
      id,
      task.streamId,
    ),
  }
}
