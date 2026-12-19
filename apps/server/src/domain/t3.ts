import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import type { z } from "zod"
import type { batchCreate, ExecutionStream, StageReport, T3Link, TaskExecution, ThreadEngineResult, ThreadMessageLimit } from "@remy/shared"
import { now, rows, run, type DB } from "../db"
import { conflict, inActiveProject, invalid, missing, node, storedEngine, type Context } from "./model"
import { mediaDirectory } from "../local"
import { redactMediaPaths, redactMediaPathsInValue } from "./media"
import { mapStage } from "./placement"
import { getStream, transition, writeHistory } from "./stages"
import { t3Status } from "./t3-status"
import { showThreadEngine, showThreadMessages, T3Error } from "./t3-cli"

type HistoryRow = Omit<TaskExecution["history"][number], "evidence"> & {
  evidenceJson: string | null
}
type LinkRow = Omit<T3Link, "status" | "pullRequests" | "dispatchEngine"> & {
  pullRequestsJson: string | null
  dispatchEngineJson: string | null
}

function activeLink(db: DB, taskId: string, streamId: string) {
  const links = rows<Pick<LinkRow, "id" | "t3ThreadId" | "environmentId" | "dispatchProject" | "dispatchEngineJson">>(
    db,
    `SELECT l.id,l.t3_thread_id,l.environment_id,l.dispatch_project,l.dispatch_engine_json
     FROM nodes n JOIN projects p ON p.id=n.project_id
     JOIN task_work_streams s ON s.task_node_id=n.id
     JOIN t3_thread_links l ON l.stream_id=s.id
     WHERE n.id=? AND n.node_kind='task' AND n.archived_at IS NULL AND p.archived_at IS NULL
       AND s.id=? AND s.cancelled_at IS NULL AND l.detached_at IS NULL AND l.is_stage_writer=1`,
    taskId,
    streamId,
  )
  if (!links.length) return missing("找不到已关联的 T3 会话")
  if (links.length !== 1) return conflict("T3 会话绑定冲突")
  return links[0]
}

export async function readStreamEngine(
  db: DB,
  taskId: string,
  streamId: string,
  signal: AbortSignal,
): Promise<ThreadEngineResult> {
  const link = activeLink(db, taskId, streamId)
  const saved = storedEngine(link.dispatchEngineJson)
  if (saved) return { engine: saved, source: "dispatch" }
  const unknown: ThreadEngineResult = { engine: null, source: "unknown" }
  if (!link.t3ThreadId || !link.environmentId) return unknown
  let engine
  try {
    engine = await showThreadEngine(link.t3ThreadId, link.environmentId, link.dispatchProject, signal)
  } catch (error) {
    if (!(error instanceof T3Error)) throw error
  }
  if (!isDeepStrictEqual(link, activeLink(db, taskId, streamId))) return conflict("T3 会话绑定已变更")
  return engine ? { engine, source: "live" } : unknown
}

export async function readStreamMessages(
  db: DB,
  taskId: string,
  streamId: string,
  limit: ThreadMessageLimit,
  signal: AbortSignal,
) {
  const link = activeLink(db, taskId, streamId)
  if (!link.t3ThreadId || !link.environmentId) return conflict("请先同步核对 T3 会话")
  const result = await showThreadMessages(link.t3ThreadId, link.environmentId, link.dispatchProject, limit, signal)
  // The task may have been archived or its binding detached while T3 was reading.
  if (!isDeepStrictEqual(link, activeLink(db, taskId, streamId))) return conflict("T3 会话绑定已变更")
  const location = db.location()
  return location ? redactMediaPathsInValue(result, mediaDirectory(location)) : result
}

export function taskExecution(db: DB, id: string): TaskExecution {
  const task = node(db, id)
  if (!task.stage) return invalid("请选择 Task")
  const streams = rows<ExecutionStream>(
    db,
    "SELECT * FROM task_work_streams WHERE task_node_id=? AND cancelled_at IS NULL ORDER BY position",
    id,
  )
  const links = rows<LinkRow>(
    db,
    `SELECT l.id,l.stream_id,l.dispatch_code,l.dispatch_project,l.dispatch_base_ref,l.dispatch_engine_json,
       l.dispatch_worktree,l.dispatch_branch,l.dispatch_directory,
       l.environment_id,l.t3_thread_id,l.worktree_path,
       l.branch,l.run_status_raw,l.latest_run_id,l.pending_request_count,l.pull_requests_json,
       l.deep_link,l.sync_state,l.last_error,l.last_summary,l.last_synced_at
     FROM t3_thread_links l JOIN task_work_streams s ON s.id=l.stream_id
     WHERE s.task_node_id=? AND s.cancelled_at IS NULL AND l.detached_at IS NULL
       AND l.is_stage_writer=1 ORDER BY s.position`,
    id,
  ).map(({ pullRequestsJson, dispatchEngineJson, ...link }) => ({
    ...link,
    dispatchEngine: storedEngine(dispatchEngineJson),
    status: t3Status(link),
    pullRequests: pullRequestsJson ? JSON.parse(pullRequestsJson) : [],
  }))
  const history = rows<HistoryRow>(
    db,
    `SELECT h.stream_id,h.stage_revision,h.round_no,h.from_stage,h.to_stage,h.action,
       h.summary,h.evidence_json,h.created_at FROM stage_history h
     JOIN task_work_streams s ON h.stream_id=s.id WHERE s.task_node_id=? ORDER BY h.rowid`,
    id,
  ).map(({ evidenceJson, ...item }) => ({
    ...item,
    evidence: evidenceJson ? JSON.parse(evidenceJson) : null,
  }))
  return { taskId: id, stage: task.stage, streams, links, history }
}

export function createBatch(c: Context, id: string, input: z.infer<typeof batchCreate>) {
  const task = node(c.db, id)
  if (!task.streamId) return invalid("请选择 Task")
  if (
    c.actor.actorKind !== "human" ||
    task.status !== "open" ||
    getStream(c.db, task.streamId).stage === "human_accept"
  )
    conflict("仅可在人工验收前为开放的 Task 新增批次")
  const streamId = c.newId("stream")
  run(
    c.db,
    `INSERT INTO task_work_streams(id,task_node_id,kind,title,position,required,stage,round_no)
     SELECT ?,?,'batch',?,max(position)+1,?,'clarify',? FROM task_work_streams WHERE task_node_id=?`,
    streamId,
    id,
    input.title,
    Number(input.required),
    task.roundNo,
    id,
  )
  writeHistory(
    c,
    { id, streamId, roundNo: task.roundNo, stage: "clarify", stageRevision: 1 },
    null,
    "entered",
    input.title,
  )
  const clock = now()
  run(c.db, "UPDATE nodes SET last_progress_at=?,updated_at=? WHERE id=?", clock, clock, id)
  if (input.required && task.stage !== "clarify") mapStage(c.db, task, "clarify")
  return taskExecution(c.db, id)
}

// Evidence object key order has never been part of event identity.
function reportDigest(input: StageReport) {
  const json = JSON.stringify(input, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
      : value)
  return createHash("sha256").update(json).digest("hex")
}

// The caller holds BEGIN IMMEDIATE. Replay the original receipt even if this
// stream has since moved on, and reject reuse of the key for a different report.
export function reportStage(c: Context, input: StageReport) {
  const previous = c.db
    .prepare("SELECT payload_json FROM activity_events WHERE source=? AND source_event_key=?")
    .get(c.actor.source, input.eventId)
  if (previous) {
    const saved = JSON.parse(String(previous.payload_json))
    const same = saved.reportDigest ? saved.reportDigest === reportDigest(input) : isDeepStrictEqual(saved.report, input)
    if (!same) conflict("此 eventId 已用于其他事件")
    getStream(c.db, input.streamId)
  } else {
    const report = { ...input }
    const location = c.db.location()
    if (location) {
      const dir = mediaDirectory(location)
      report.summary = redactMediaPaths(input.summary, dir)
      if (input.evidence !== undefined) report.evidence = redactMediaPathsInValue(input.evidence, dir)
    }
    const digest = isDeepStrictEqual(report, input) ? undefined : reportDigest(input)
    const reporter = { ...c, actor: { ...c.actor, sourceEventKey: input.eventId } }
    transition(
      reporter,
      input.streamId,
      {
        action: "advance",
        toStage: input.toStage,
        expectedStageRevision: input.expectedStageRevision,
        reason: report.summary,
      },
      { report, reportDigest: digest },
    )
    run(
      c.db,
      `WITH RECURSIVE upstream(id) AS (
         SELECT source_node_id FROM node_edges WHERE target_node_id=? AND is_visual_only=0
         UNION SELECT e.source_node_id FROM node_edges e JOIN upstream u ON e.target_node_id=u.id
           WHERE e.is_visual_only=0
       ) UPDATE nodes SET last_progress_at=? WHERE id IN upstream AND archived_at IS NULL`,
      input.taskId,
      now(),
    )
  }
  return {
    taskId: input.taskId,
    streamId: input.streamId,
    eventId: input.eventId,
    roundNo: input.roundNo,
    stage: input.toStage,
    stageRevision: input.expectedStageRevision + 1,
    duplicate: !!previous,
  }
}

export function listSyncGaps(db: DB) {
  return rows<{
    taskId: string
    title: string
    streamId: string
    streamTitle: string
    roundNo: number
    expectedStageRevision: number
    stage: ExecutionStream["stage"]
    syncState: T3Link["syncState"]
    lastSyncedAt: string | null
    lastError: string | null
    deepLink: string | null
    dispatchCode: string | null
  }>(
    db,
    `SELECT n.id AS task_id,n.title,s.id AS stream_id,s.title AS stream_title,s.round_no,
       s.stage_revision AS expected_stage_revision,s.stage,l.sync_state,l.last_synced_at,
       l.last_error,l.deep_link,l.dispatch_code
     FROM t3_thread_links l JOIN task_work_streams s ON l.stream_id=s.id
     JOIN nodes n ON s.task_node_id=n.id WHERE n.archived_at IS NULL AND ${inActiveProject("n")} AND n.status!='completed'
       AND s.cancelled_at IS NULL AND l.detached_at IS NULL AND l.is_stage_writer=1
       AND l.sync_state IN ('stage_pending','stale','error') ORDER BY n.id,s.position`,
  )
}
