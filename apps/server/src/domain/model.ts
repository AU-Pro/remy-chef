import { randomUUID } from "node:crypto"
import { CardColor, CardWash, normalizeT3Engine, stages, T3Engine } from "@remy/shared"
import { taskSignals } from "./task-signals"
import type {
  ActorContext,
  Canvas,
  CanvasImage,
  CardScheme,
  ColorToken,
  Column,
  Edge,
  Frame,
  NodeRef,
  Project,
  ProjectSummary,
  WorkNode,
} from "@remy/shared"
import { now, rows, run, type DB, type Value } from "../db"

export class Problem extends Error {
  constructor(
    readonly status: 403 | 404 | 409 | 413 | 415 | 422,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
  }
}
export const missing = (message = "记录不存在"): never => {
  throw new Problem(404, "not_found", message)
}
export const conflict = (message: string, details?: unknown): never => {
  throw new Problem(409, "conflict", message, details)
}
export const invalid = (message: string): never => {
  throw new Problem(422, "invalid_input", message)
}
export const stale = (details?: unknown): never => {
  throw new Problem(
    409,
    "revision_conflict",
    "内容已被更新，请载入最新版",
    details,
  )
}
export interface Context {
  db: DB
  actor: ActorContext
  newId: (kind: string) => string
}
export const context = (
  db: DB,
  actor: ActorContext = {
    actorKind: "human",
    actorId: "local",
    source: "http",
  },
): Context => ({
  db,
  actor,
  newId: () => randomUUID(),
})
export function event(
  c: Context,
  type: string,
  nodeId: string | null,
  payload: unknown = {},
  streamId: string | null = null,
  linkId: string | null = null,
) {
  const id = c.newId("event")
  run(
    c.db,
    "INSERT INTO activity_events(id,node_id,stream_id,thread_link_id,actor_kind,actor_id,source,source_event_key,type,payload_json) VALUES(?,?,?,?,?,?,?,?,?,?)",
    id,
    nodeId,
    streamId,
    linkId,
    c.actor.actorKind,
    c.actor.actorId,
    c.actor.source,
    c.actor.sourceEventKey ?? null,
    type,
    JSON.stringify(payload),
  )
  return id
}
// Migration 007 guarantees valid JSON. Never forward an unrecognized engine.
export function storedEngine(json: string | null) {
  if (!json) return null
  const result = T3Engine.safeParse(JSON.parse(json))
  return result.success ? normalizeT3Engine(result.data) : null
}

type ProjectRow = Omit<Project, "defaultT3Engine"> & { defaultT3EngineJson: string | null; identityColor: Project["color"] }

function projectFromRow({ defaultT3EngineJson, identityColor, ...row }: ProjectRow): Project {
  return { ...row, color: identityColor, defaultT3Engine: storedEngine(defaultT3EngineJson) }
}

export function projects(db: DB) {
  return rows<ProjectRow>(
    db,
    "SELECT * FROM projects WHERE archived_at IS NULL ORDER BY sort_key,id",
  ).map(projectFromRow)
}
export function project(db: DB, id: string) {
  const row = rows<ProjectRow>(
    db,
    "SELECT * FROM projects WHERE id=? AND archived_at IS NULL",
    id,
  )[0]
  return row ? projectFromRow(row) : missing("项目不存在")
}
export function projectSummaries(db: DB, activeId?: string) {
  return rows<ProjectSummary>(
    db,
    `SELECT p.id,p.name,p.archived_at,
       (SELECT count(*) FROM nodes WHERE project_id=p.id AND archived_at IS NULL) AS node_count,
       (SELECT count(*) FROM md_drafts WHERE project_id=p.id AND archived_at IS NULL) AS draft_count
     FROM projects p WHERE ${activeId ? "p.id=? AND p.archived_at IS NULL" : "p.archived_at IS NOT NULL"}
     ORDER BY p.archived_at DESC,p.id`,
    ...(activeId ? [activeId] : []),
  )
}

// Unassigned records belong to the “none” workspace and stay visible.
export const inActiveProject = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM projects p WHERE p.id=${alias}.project_id AND p.archived_at IS NOT NULL)`

// Project the earliest outstanding required stage, but keep the main stream's
// identity and revision for existing commands. History always uses its own stream.
const stageOrder = stages.map((name, index) => `WHEN '${name}' THEN ${index}`).join(" ")
export const taskStageSql = `(SELECT w.stage FROM task_work_streams w
  WHERE w.task_node_id=n.id AND w.cancelled_at IS NULL AND w.required=1
    AND (w.kind='main' OR w.handoff_ready_at IS NULL)
  ORDER BY CASE w.stage ${stageOrder} END LIMIT 1)`

type StoredColors = { markColor: string | null; cardWash: string | null; borderColor: string | null }
export type CardRow<T> = Omit<T, keyof CardScheme | "borderColor"> & StoredColors

export function cardFromRow<T extends StoredColors>({ markColor, cardWash, borderColor, ...card }: T) {
  return {
    ...card,
    cardColor: markColor === null ? null : CardColor.safeParse(markColor).data ?? null,
    cardWash: cardWash === null ? null : CardWash.safeParse(cardWash).data ?? null,
    borderColor: borderColor === null ? null : CardColor.safeParse(borderColor).data ?? null,
  }
}

const imageFields = `i.id,i.project_id,'/api/media/' || i.media_id AS url,i.x,i.y,i.layout_revision,i.archived_at`

function imagesForNodes(db: DB, cards: { id: string }[]) {
  const images = new Map<string, CanvasImage[]>()
  if (!cards.length) return images
  // Existing references outlive removal from the canvas.
  const links = rows<CanvasImage & { nodeId: string }>(db,
    `SELECT r.node_id,${imageFields} FROM node_images r JOIN canvas_images i ON i.id=r.image_id
     WHERE r.node_id IN (SELECT value FROM json_each(?)) ORDER BY r.node_id,r.position`,
    JSON.stringify(cards.map((card) => card.id)))
  for (const { nodeId, ...image } of links) {
    const group = images.get(nodeId) ?? []
    group.push(image)
    images.set(nodeId, group)
  }
  return images
}

export function allNodes(db: DB, where: string, ...params: Value[]) {
  type Card = CardRow<Omit<WorkNode, "attention" | "t3DeepLink" | "t3Status">> & {
    cardColor: ColorToken | null
    archiveSource: string | null
    archiveOrder: number | null
  }
  const cards = rows<Card>(
    db,
    `SELECT n.*,p.name AS project_name,s.id AS stream_id,${taskStageSql} AS stage,s.stage_revision,s.round_no,
       (SELECT h.summary FROM task_work_streams w JOIN stage_history h ON h.stream_id=w.id
          JOIN activity_events a ON a.id=h.activity_event_id
          WHERE w.task_node_id=n.id AND w.cancelled_at IS NULL AND a.actor_kind='agent'
          AND h.summary IS NOT NULL ORDER BY h.rowid DESC LIMIT 1) AS t3_summary
     FROM nodes n LEFT JOIN projects p ON n.project_id=p.id
     LEFT JOIN task_work_streams s ON s.task_node_id=n.id AND s.kind='main' AND s.cancelled_at IS NULL
     WHERE p.archived_at IS NULL AND ` + where,
    ...params,
  )
  const signals = taskSignals(db, cards)
  const images = imagesForNodes(db, cards)
  return cards.map(({ cardColor: _legacyColor, archiveSource: _source, archiveOrder: _order, ...card }): WorkNode => {
    const signal = signals.get(card.id)
    return {
      ...cardFromRow(card),
      images: images.get(card.id) ?? [],
      attention: signal?.attention ?? null,
      t3Status: signal?.status ?? null,
      t3DeepLink: signal?.deepLink ?? null,
    }
  })
}
export function nodes(db: DB, where: string, ...params: Value[]) {
  return allNodes(db, "n.archived_at IS NULL AND " + where, ...params)
}
export function node(db: DB, id: string) {
  return nodes(db, "n.id=?", id)[0] ?? missing("节点不存在或已归档")
}
export function nodeRef({ id, title, nodeKind, archivedAt, stage }: Pick<
  WorkNode,
  "id" | "title" | "nodeKind" | "archivedAt" | "stage"
>): NodeRef {
  return { id, title, nodeKind, archived: archivedAt !== null, stage }
}
export function frame(db: DB, id: string) {
  return (
    rows<Frame>(db, `SELECT * FROM canvas_frames f WHERE id=? AND ${inActiveProject("f")}`, id)[0] ??
    missing("矩形框不存在")
  )
}
export function columns(db: DB, projectId: string | null): Column[] {
  return rows<Omit<Column, "boundStages"> & { boundStagesJson: string }>(
    db,
    `SELECT c.*,
   (SELECT COUNT(*) FROM nodes n WHERE (n.board_column_id=c.id OR n.global_board_column_id=c.id) AND n.archived_at IS NULL AND ${inActiveProject("n")}) active_count,
   (SELECT COUNT(*) FROM nodes n WHERE (n.board_column_id=c.id OR n.global_board_column_id=c.id) AND n.archive_source='archive' AND ${inActiveProject("n")}) archived_count
   FROM board_columns c WHERE c.project_id IS ? ORDER BY c.position,c.id`,
    projectId,
  ).map(({ boundStagesJson, ...row }) => ({
    ...row,
    boundStages: JSON.parse(boundStagesJson),
  }))
}
export function canvas(db: DB, space: string): Canvas {
  const pid = space === "none" ? null : project(db, space).id
  const progress = rows<{ id: string; total: number; completed: number }>(
    db,
    `SELECT r.id, count(t.id) AS total,
       count(t.id) FILTER (WHERE t.status='completed') AS completed
     FROM nodes r
     LEFT JOIN node_edges e ON e.source_node_id=r.id AND e.relation='derive' AND e.is_visual_only=0
     LEFT JOIN nodes t ON t.id=e.target_node_id AND t.node_kind='task' AND t.archived_at IS NULL
     WHERE r.project_id IS ? AND r.node_kind='requirement' AND r.archived_at IS NULL
     GROUP BY r.id`,
    pid,
  )
  const items = nodes(db, "n.project_id IS ? ORDER BY n.created_at,n.id", pid)
  const edges = rows<Edge>(
    db,
    `SELECT e.* FROM node_edges e JOIN nodes n ON n.id=e.source_node_id JOIN nodes t ON t.id=e.target_node_id WHERE n.project_id IS ? AND n.archived_at IS NULL AND t.archived_at IS NULL`,
    pid,
  )
  // The earliest outstanding reported stage is a display hint for ancestors.
  // A visual reference never links two workflows or changes a node's status.
  const byId = new Map(items.map((n) => [n.id, n]))
  const parents = new Map<string, WorkNode[]>()
  for (const edge of edges) {
    if (edge.isVisualOnly) continue
    const list = parents.get(edge.targetNodeId) ?? []
    list.push(byId.get(edge.sourceNodeId)!)
    parents.set(edge.targetNodeId, list)
  }
  const pending = items.filter((n) => n.t3Summary && n.status === "open" && n.stage)
  pending.sort((a, b) => stages.indexOf(a.stage!) - stages.indexOf(b.stage!))
  for (const task of pending) {
    const queue = [task]
    for (const child of queue) {
      for (const parent of parents.get(child.id) ?? []) {
        if (parent.downstreamStage) continue
        parent.downstreamStage = task.stage!
        queue.push(parent)
      }
    }
  }
  return {
    space,
    nodes: items,
    images: rows<CanvasImage>(db,
      `SELECT ${imageFields} FROM canvas_images i WHERE i.project_id IS ? AND i.archived_at IS NULL
       ORDER BY i.created_at,i.id`, pid),
    frames: rows<Frame>(
      db,
      "SELECT * FROM canvas_frames WHERE project_id IS ? ORDER BY z_index,sort_key",
      pid,
    ),
    progress: Object.fromEntries(
      progress.map(({ id, total, completed }) => [
        id,
        { total, completed, ratio: total ? completed / total : 0 },
      ]),
    ),
    edges,
  }
}
export function recordEdge(
  c: Context,
  source: string,
  target: string,
  relation: Edge["relation"],
  sourceSide: Edge["sourceSide"] = "right",
  targetSide: Edge["targetSide"] = "left",
) {
  const a = node(c.db, source),
    b = node(c.db, target)
  if (a.projectId !== b.projectId || source === target)
    conflict("连线必须连接同一空间内的两个不同节点")
  if (
    relation !== "reference" &&
    c.db
      .prepare(
        `WITH RECURSIVE ancestors(id) AS (SELECT ? UNION SELECT source_node_id FROM node_edges JOIN ancestors ON target_node_id=ancestors.id WHERE is_visual_only=0) SELECT 1 FROM ancestors WHERE id=?`,
      )
      .get(source, target)
  )
    conflict("此关系会形成循环")
  if (
    c.db
      .prepare(
        "SELECT 1 FROM node_edges WHERE source_node_id=? AND target_node_id=? AND relation=?",
      )
      .get(source, target, relation)
  )
    conflict("这条连线已存在")
  const id = c.newId("edge"),
    eid = event(c, relation, source, { target })
  run(
    c.db,
    "INSERT INTO node_edges(id,source_node_id,target_node_id,relation,is_visual_only,activity_event_id,source_side,target_side) VALUES(?,?,?,?,?,?,?,?)",
    id,
    source,
    target,
    relation,
    Number(relation === "reference"),
    eid,
    sourceSide,
    targetSide,
  )
  if (relation !== "reference")
    run(
      c.db,
      "UPDATE nodes SET last_progress_at=?,updated_at=? WHERE id IN (?,?)",
      now(),
      now(),
      source,
      target,
    )
  return { id }
}

export function deleteEdge(c: Context, id: string) {
  const edge =
    c.db.prepare(`SELECT e.is_visual_only FROM node_edges e JOIN nodes n ON n.id=e.source_node_id
      WHERE e.id=? AND ${inActiveProject("n")}`).get(id) ??
    missing()
  if (!edge.is_visual_only) conflict("请在画布选中演进线，按 Delete 或 Backspace 解除关系")
  run(c.db, "DELETE FROM node_edges WHERE id=?", id)
  return { id }
}
