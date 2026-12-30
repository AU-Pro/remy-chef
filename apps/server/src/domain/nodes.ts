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
  Problem,
  project,
  recordEdge,
  stale,
  type Context,
} from "./model"
import { compact, custom, matching, nextPosition } from "./placement"
import { deleteFrame } from "./layout"
import { resolveMedia } from "./media"
import { writeHistory } from "./stages"
import { cryoNode } from "./cryo"

function initialPlacement(db: DB, projectId: string | null) {
  const global = matching(columns(db, null), "clarify")
  const local = custom(db, projectId) ? matching(columns(db, projectId), "clarify") : global
  return {
    board_column_id: local,
    board_position: nextPosition(db, local, false, projectId),
    global_board_column_id: global,
    global_board_position: nextPosition(db, global, true, null),
  }
}

function createMainStream(c: Context, id: string) {
  run(
    c.db,
    "INSERT INTO task_work_streams(id,task_node_id,kind,title,position,required,stage) VALUES(?,?,'main','主线',0,1,'clarify')",
    c.newId("stream"),
    id,
  )
  writeHistory(c, node(c.db, id), null, "entered", null)
}

function saveImages(
  c: Context,
  card: Pick<S.WorkNode, "id" | "projectId" | "images">,
  imageIds: string[] | undefined,
) {
  if (!imageIds) return false
  const existing = card.images ?? []
  if (imageIds.length === existing.length && imageIds.every((id, i) => id === existing[i].id))
    return false

  // Removed images may stay on this card, but cannot form new references.
  const retained = new Set(existing.map((image) => image.id))
  const added = imageIds.filter((id) => !retained.has(id))
  if (added.length) {
    const images = rows<{ mediaId: string }>(c.db,
      `SELECT media_id FROM canvas_images WHERE project_id IS ? AND archived_at IS NULL
       AND id IN (SELECT value FROM json_each(?))`, card.projectId, JSON.stringify(added))
    if (images.length !== added.length) conflict("参考图已移除或不在当前空间")
    for (const image of images)
      if (!resolveMedia(c.db, S.mediaUrl(image.mediaId)))
        throw new Problem(409, "media_unavailable", "参考图不存在或已损坏，请重新上传")
  }

  if (existing.length) run(c.db, "DELETE FROM node_images WHERE node_id=?", card.id)
  const link = c.db.prepare("INSERT INTO node_images(id,node_id,image_id,position) VALUES(?,?,?,?)")
  imageIds.forEach((id, position) => link.run(c.newId("node_image"), card.id, id, position))
  return true
}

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
    cardWash = null,
    borderWidth = 0,
    borderColor = null,
    icon = null,
    iconColor = null,
  } = input
  if (projectId) project(c.db, projectId)
  const id = c.newId("node"),
    task = nodeKind === "task"
  const placement = task ? initialPlacement(c.db, projectId) : null
  run(
    c.db,
    `INSERT INTO nodes(id,project_id,node_kind,title,body_md,x,y,importance,urgency,target_version,
       mark_color,card_wash,border_width,border_color,icon,icon_color,
       board_column_id,board_position,global_board_column_id,global_board_position)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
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
    cardWash,
    borderWidth,
    borderColor,
    icon,
    iconColor,
    placement?.board_column_id ?? null,
    placement?.board_position ?? null,
    placement?.global_board_column_id ?? null,
    placement?.global_board_position ?? null,
  )
  saveImages(c, { id, projectId }, input.imageIds)
  if (task) createMainStream(c, id)
  else event(c, "node.created", id)
  return node(c.db, id)
}

function checkTaskRetraction(db: DB, task: S.WorkNode) {
  if (db.prepare("SELECT 1 FROM task_work_streams WHERE task_node_id=? AND kind='batch'").get(task.id))
    conflict("这个 Task 创建过执行批次，即使已取消也不能转回需求")
  if (db.prepare(`SELECT 1 FROM t3_thread_links l JOIN task_work_streams s ON s.id=l.stream_id
    WHERE s.task_node_id=?`).get(task.id))
    conflict("这个 Task 已派发过，即使已解绑也不能转回需求")
  // Every stage change, including dragging back or undoing, increases this revision.
  if (task.stage !== "clarify" || task.stageRevision !== 1)
    conflict("只有从未推进过的 Task 才能转回需求，拖回澄清也不能转换")
}

export function convertNode(c: Context, id: string, input: S.NodeConvert) {
  if (c.actor.actorKind !== "human") conflict("转换卡片类型需要人工操作")
  const { db } = c
  const { fromKind, toKind, space, expectedBodyRevision } = input
  const current = node(db, id)
  if ((current.projectId ?? "none") !== space) conflict("卡片不在当前空间")
  if (current.nodeKind !== fromKind) conflict("卡片类型已变化，请刷新后核对")
  if (current.bodyRevision !== expectedBodyRevision) stale(current)
  if (current.status !== "open") conflict("只有开放的卡片可以转换类型")
  if (!S.conversionTargets[fromKind].includes(toKind))
    invalid("议题可转为需求，提案与需求、需求与 Task 可相互转换")

  // Archived endpoints still participate in lineage. Only the source of a
  // derivation can become a requirement or proposal without unlinking.
  const links = rows<Pick<S.Edge, "relation" | "sourceNodeId"> & { archived: number }>(db,
    `SELECT e.relation,e.source_node_id,other.archived_at IS NOT NULL AS archived
      FROM node_edges e JOIN nodes other ON other.id=CASE WHEN e.source_node_id=? THEN e.target_node_id ELSE e.source_node_id END
      WHERE e.is_visual_only=0 AND (e.source_node_id=? OR e.target_node_id=?)
      ORDER BY archived DESC`, id, id, id)
  for (const link of links) {
    if (link.relation === "derive" && link.sourceNodeId === id && toKind !== "task") continue
    const name = link.relation === "merge" ? "合并" : link.relation === "split" ? "拆分" : "派生"
    if (link.archived)
      conflict(`与已归档卡片的${name}关系仍然保留，当前卡片无法转为${S.kindNames[toKind]}。归档后连线在画布上不可见。`)
    conflict(`请先解除${name}关系，再转为${S.kindNames[toKind]}。`)
  }
  if (fromKind === "task") checkTaskRetraction(db, current)
  if (input.imageIds?.length && toKind !== "requirement") invalid("仅转为需求时可选择参考图")
  const imagesChanged = saveImages(c, current, input.imageIds)
  const clock = now()
  const placement = toKind === "task" ? initialPlacement(db, current.projectId) : {
    board_column_id: null, board_position: null,
    global_board_column_id: null, global_board_position: null,
  }
  patch(db, "nodes", id, {
    node_kind: toKind, ...placement, last_progress_at: clock, updated_at: clock,
    body_revision: imagesChanged ? current.bodyRevision + 1 : undefined,
  })
  if (fromKind === "task") {
    patch(db, "task_work_streams", current.streamId!, { cancelled_at: clock, updated_at: clock })
    compact(db)
  }
  if (toKind === "task") {
    const resumed = run(db, `UPDATE task_work_streams SET cancelled_at=NULL,updated_at=?
      WHERE task_node_id=? AND kind='main'`, clock, id)
    if (!resumed.changes) createMainStream(c, id)
  }
  event(c, "node.converted", id, { fromKind, toKind })
  return node(db, id)
}
export function updateNode(
  c: Context,
  id: string,
  v: z.infer<typeof S.nodePatch>,
) {
  const current = node(c.db, id)
  if (v.expectedBodyRevision !== undefined && current.bodyRevision !== v.expectedBodyRevision) stale(current)
  if (v.imageIds?.length && current.nodeKind !== "requirement") invalid("请在需求中选择参考图")
  const imagesChanged = saveImages(c, current, v.imageIds)
  const editing = v.title !== undefined || v.bodyMd !== undefined || imagesChanged
  patch(c.db, "nodes", id, {
    title: v.title,
    body_md: v.bodyMd,
    body_revision: editing ? current.bodyRevision + 1 : undefined,
    last_progress_at: editing ? now() : undefined,
    importance: v.importance,
    urgency: v.urgency,
    target_version: v.targetVersion,
    mark_color: v.cardColor,
    card_wash: v.cardWash,
    border_width: v.borderWidth,
    border_color: v.borderColor,
    icon: v.icon,
    icon_color: v.iconColor,
    updated_at: now(),
  })
  if (editing || v.importance !== undefined || v.urgency !== undefined || v.targetVersion !== undefined)
    event(c, "node.edited", id)
  return node(c.db, id)
}
export function duplicate(c: Context, id: string) {
  const n = node(c.db, id)
  return createNode(c, {
    ...n,
    imageIds: n.images?.filter((image) => !image.archivedAt).map((image) => image.id),
    title: n.title + "（副本）",
    x: n.x + 48,
    y: n.y + 48,
  })
}
function archiveNodes(c: Context, targets: Pick<S.WorkNode, "id" | "nodeKind">[]) {
  if (c.actor.actorKind !== "human") conflict("归档需要人工确认")
  const clock = now()
  for (const { id } of targets) {
    const eventId = event(c, "node.archived", id)
    run(c.db, `UPDATE nodes SET archived_at=?,archive_source='archive',
      archive_order=(SELECT rowid FROM activity_events WHERE id=?),updated_at=? WHERE id=?`,
    clock, eventId, clock, id)
  }
  if (targets.some((n) => n.nodeKind === "task")) compact(c.db)
}
export function archive(c: Context, id: string) {
  archiveNodes(c, [node(c.db, id)])
  return { id }
}
export function deleteSelection(c: Context, { space, nodeIds, edgeIds, frameIds, imageIds }: S.CanvasDelete) {
  const pid = space === "none" ? null : project(c.db, space).id
  const targets = rows<Pick<S.WorkNode, "id" | "nodeKind">>(c.db,
    `SELECT id,node_kind FROM nodes WHERE project_id IS ? AND archived_at IS NULL
      AND id IN (SELECT value FROM json_each(?))`, pid, JSON.stringify(nodeIds))
  if (targets.length !== nodeIds.length) conflict("选中卡片已离开当前空间")
  const edges = rows<S.Edge>(c.db,
    `SELECT e.* FROM node_edges e
      JOIN nodes a ON a.id=e.source_node_id JOIN nodes b ON b.id=e.target_node_id
      WHERE e.id IN (SELECT value FROM json_each(?))
        AND a.project_id IS ? AND b.project_id IS ? AND a.archived_at IS NULL AND b.archived_at IS NULL`,
    JSON.stringify(edgeIds), pid, pid)
  if (edges.length !== edgeIds.length) conflict("所选连线不存在或已离开当前空间")
  const frames = c.db.prepare(`SELECT id FROM canvas_frames WHERE project_id IS ?
    AND id IN (SELECT value FROM json_each(?))`).all(pid, JSON.stringify(frameIds))
  if (frames.length !== frameIds.length) conflict("所选矩形框不存在或已离开当前空间")
  if (imageIds?.length) {
    const clock = now()
    const result = run(c.db, `UPDATE canvas_images SET archived_at=?,updated_at=?,layout_revision=layout_revision+1
      WHERE project_id IS ? AND archived_at IS NULL AND id IN (SELECT value FROM json_each(?))`,
      clock, clock, pid, JSON.stringify(imageIds))
    if (result.changes !== imageIds.length) conflict("所选图片已移除或已离开当前空间")
  }
  archiveNodes(c, targets)
  // Archiving an endpoint already hides the edge. Keep that relationship intact.
  const archived = new Set(nodeIds)
  const removed = edges.filter((e) => !archived.has(e.sourceNodeId) && !archived.has(e.targetNodeId))
  for (const edge of removed) {
    run(c.db, "DELETE FROM node_edges WHERE id=?", edge.id)
    if (edge.relation === "merge")
      run(c.db, `UPDATE nodes SET status='open',updated_at=? WHERE id=? AND status='merged'
        AND NOT EXISTS (SELECT 1 FROM node_edges WHERE source_node_id=nodes.id AND relation='merge')`,
      now(), edge.sourceNodeId)
  }
  for (const id of frameIds) deleteFrame(c, id)
  return { nodeIds, edgeIds: removed.map((e) => e.id), frameIds, imageIds }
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
    imageIds: v.imageIds,
    bodyMd: S.mergedBody(sources),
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
  // Undo reinserts an edge. Its original event keeps the merge selection order.
  const links = rows<{ sourceNodeId: string }>(
    db,
    `SELECT e.source_node_id FROM node_edges e LEFT JOIN activity_events a ON a.id=e.activity_event_id
      WHERE e.target_node_id=? AND e.relation='merge' AND e.is_visual_only=0 ORDER BY a.rowid,e.rowid`,
    id,
  )
  if (!links.length) return []
  const cards = allNodes(db, "n.id IN (SELECT value FROM json_each(?))",
    JSON.stringify(links.map((e) => e.sourceNodeId)))
  const byId = new Map(cards.map((card) => [card.id, card]))
  return links.flatMap((e) => byId.get(e.sourceNodeId) ?? [])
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
    conflict("至少一条活动子 Task 且全部完成后，才能完结需求")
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
