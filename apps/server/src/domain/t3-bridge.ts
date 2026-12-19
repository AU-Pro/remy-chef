import { randomUUID } from "node:crypto"
import type { z } from "zod"
import {
  DEFAULT_T3_ENGINE, normalizeT3Engine, WORKFLOW_MODE_DIRECTIVES,
  type ExecutionStream, type streamDispatch, type T3Engine, type WorkNode,
} from "@remy/shared"
import { now, patch, rows, run, withTransaction, type DB } from "../db"
import { conflict, context, event, invalid, node, stale, type Context } from "./model"
import { binding, buildHandoffPreview, previewHandoff, type Binding } from "./t3-handoff"
import { getStream } from "./stages"
import {
  findThread,
  handoff,
  sendThread,
  showThread,
  startThread,
  T3Error,
  threadEnvironment,
  verifyTarget,
} from "./t3-cli"

type Operation =
  | { type: "dispatch"; input: z.infer<typeof streamDispatch> }
  | { type: "send"; message: string; expectedVersion?: string }
  | { type: "sync" }

function reserve(
  c: Context, task: WorkNode, streamId: string, baseRef: string,
  target: { project: string; environment: string | null },
  engine: T3Engine,
) {
  const code = "remy-" + randomUUID().slice(0, 8)
  const linkId = c.newId("thread")
  run(
    c.db,
    `INSERT INTO t3_thread_links(id,stream_id,dispatch_code,environment_id,dispatch_project,
      dispatch_base_ref,dispatch_engine_json,is_stage_writer,sync_state) VALUES(?,?,?,?,?,?,?,1,'dispatching')`,
    linkId,
    streamId,
    code,
    target.environment,
    target.project,
    baseRef,
    JSON.stringify(engine),
  )
  event(c, "t3.dispatch", task.id, { dispatchCode: code, baseRef }, streamId, linkId)
  return binding(c.db, streamId)
}

const bridge = (db: DB) => context(db, { actorKind: "bridge", actorId: "t3", source: "t3-cli" })

function deepLink(environment: string | null, id: string) {
  return environment
    ? `t3code://threads/${encodeURIComponent(environment)}/${encodeURIComponent(id)}`
    : null
}

async function bindThread(
  db: DB,
  taskId: string,
  link: Binding,
  launch?: { title: string; body: string },
  checkCurrent?: () => void,
) {
  const { dispatchCode: code, dispatchProject: project } = link
  if (!code || !project) throw new T3Error("缺少原派发信息，请先在 T3 核对会话")
  const lookup = () => findThread(project, code)
  let ref
  let started = false
  if (launch) {
    const engine = link.dispatchEngine
    if (!engine) throw new T3Error("未记录本次派发的主控，请核对后重试")
    const directive = WORKFLOW_MODE_DIRECTIVES[engine.workflowMode]
    try {
      ref = await startThread(
        project,
        code,
        link.dispatchBaseRef ?? "HEAD",
        launch.title,
        directive ? directive + "\n\n" + launch.body : launch.body,
        engine,
      )
      started = true
    } catch (error) {
      if (!(error instanceof T3Error)) throw error
      // T3 can create a thread before the process times out. Never auto-retry a write.
      ref = await lookup()
      if (!ref) throw error
    }
  } else {
    ref = await lookup()
    if (!ref) return false
  }
  if (!db.isOpen) return false
  const environment = threadEnvironment(ref) ?? (started ? link.environmentId : null)
  if (link.environmentId && environment !== link.environmentId)
    throw new T3Error("T3 环境与项目配置不一致")
  const id = ref.threadId
  withTransaction(db, () => {
    checkCurrent?.()
    patch(db, "t3_thread_links", link.id, {
      t3_thread_id: id,
      environment_id: environment,
      deep_link: deepLink(environment, id),
      updated_at: now(),
    })
    event(
      bridge(db),
      "t3.bound",
      taskId,
      { dispatchCode: code, threadId: id },
      link.streamId,
      link.id,
    )
  })
  return true
}

function awaitingReport(db: DB, link: Binding, stream: ExecutionStream, runId: string | null) {
  if (link.awaitingReport) return true
  if (!runId || runId === link.latestRunId) return false

  // A queued send still shows the previous run. Compare the first new run
  // with the revision sent to T3, even if a report arrived before send returned.
  const sent = db
    .prepare(
      `SELECT json_extract(payload_json,'$.stageRevision') AS revision,
              json_extract(payload_json,'$.previousRunId') AS previous_run_id
       FROM activity_events WHERE stream_id=? AND thread_link_id=? AND type='t3.send'
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get(stream.id, link.id)
  if (sent?.revision != null && sent.previous_run_id === link.latestRunId)
    return sent.revision === stream.stageRevision

  // Runs started directly in T3 have no Remy send event.
  return !!link.latestRunId && !!link.lastSyncedAt && stream.updatedAt <= link.lastSyncedAt
}

async function refresh(db: DB, taskId: string, link: Binding) {
  const id = link.t3ThreadId!
  const snapshot = await showThread(id)
  if (!db.isOpen) return
  const environment = snapshot.environmentId ?? link.environmentId
  if (link.environmentId && link.environmentId !== environment)
    throw new T3Error("T3 返回了其他环境中的会话")
  withTransaction(db, () => {
    // The agent may have reported while the CLI was reading the thread.
    const current = binding(db, link.streamId)
    const stream = getStream(db, link.streamId)
    const awaiting = awaitingReport(db, current, stream, snapshot.latestRunId)
    // A newly created idle thread with no run yet has nothing to report.
    const ended =
      !snapshot.activeRunId &&
      !snapshot.pendingRequestCount &&
      (snapshot.runStatusRaw === "completed" ||
        (snapshot.runStatusRaw === "idle" && snapshot.latestRunId !== null))
    const state =
      ended &&
      awaiting &&
      !stream.handoffReadyAt &&
      !["human_accept", "completed"].includes(stream.stage)
        ? "stage_pending"
        : "synced"
    const clock = now()
    patch(db, "t3_thread_links", link.id, {
      environment_id: environment,
      deep_link: deepLink(environment, id),
      run_status_raw: snapshot.runStatusRaw,
      // Queued snapshots may omit the last known run.
      latest_run_id: snapshot.latestRunId ?? current.latestRunId,
      pending_request_count: snapshot.pendingRequestCount,
      branch: snapshot.branch,
      worktree_path: snapshot.worktreePath,
      pull_requests_json: JSON.stringify(snapshot.pullRequests),
      sync_state: state,
      last_synced_at: clock,
      updated_at: clock,
      last_error: null,
      awaiting_report: Number(awaiting),
    })
    if (current.syncState !== state)
      event(
        bridge(db),
        "t3." + state,
        taskId,
        { status: snapshot.runStatusRaw, runId: snapshot.latestRunId },
        link.streamId,
        link.id,
      )
  })
}

// Avoid overlapping a background read with a manual dispatch or retry.
const busy = new WeakMap<DB, Set<string>>()

export async function operateT3(c: Context, streamId: string, operation: Operation) {
  const db = c.db
  const stream = getStream(db, streamId)
  const task = node(db, stream.taskNodeId)
  const active = busy.get(db) ?? new Set<string>()
  if (active.has(streamId)) {
    if (operation.type === "dispatch" && operation.input.expectedVersion) conflict("正在与 T3 通信，请稍后核对")
    if (operation.type === "send") conflict("正在与 T3 通信，请稍后续发")
    return task.id
  }
  if (operation.type !== "sync" && c.actor.actorKind !== "human")
    conflict("仅可人工派发或续发")
  let link = binding(db, streamId)
  const preview = operation.type === "sync" ? null : buildHandoffPreview(db, task, stream, link)
  const expected = operation.type === "dispatch" ? operation.input.expectedVersion
    : operation.type === "send" ? operation.expectedVersion : undefined
  if (expected && preview) {
    const action = operation.type === "dispatch" && operation.input.retry ? "retry" : operation.type
    if (expected !== preview.version || action !== preview.mode) stale()
  }
  if (operation.type !== "sync" && (task.status !== "open" || stream.handoffReadyAt))
    conflict("仅可为开放且尚未交付的执行线人工派发或续发")
  if (!link && (operation.type !== "dispatch" || operation.input.retry))
    return conflict("请先派发执行线")
  // Legacy callers can omit the version, but must still resolve an uncertain delivery first.
  if (operation.type === "send" && preview?.mode !== "send") conflict("会话状态尚未确认，请先同步核对。")
  let sending = false
  busy.set(db, active)
  active.add(streamId)
  try {
    if (operation.type === "dispatch" && preview && !link?.t3ThreadId) {
      const input = operation.input
      const engine = normalizeT3Engine(input.engine ?? link?.dispatchEngine ?? DEFAULT_T3_ENGINE)
      const body = handoff(db, preview, input.message)
      // The CLI lookup can take seconds. Re-read after it returns, while
      // holding the reservation transaction, before starting any work.
      const checkCurrent = () => {
        if (previewHandoff(db, task.id, streamId).version !== preview.version) stale()
      }
      if (!link) {
        const target = preview.destination
        if (preview.issue || !target) return invalid(preview.issue ?? "请指定 T3 项目")
        const environment = await verifyTarget(target.project, target.environment)
        link = withTransaction(db, () => {
          checkCurrent()
          return reserve(c, task, streamId, input.baseRef ?? "HEAD", { project: target.project, environment }, engine)
        })
      } else if (await bindThread(db, task.id, link, undefined, checkCurrent)) {
        link = binding(db, streamId)
      } else if (input.retry && link.syncState === "error") {
        await verifyTarget(link.dispatchProject!, link.environmentId, link.dispatchCode!)
        const baseRef = input.baseRef ?? link.dispatchBaseRef ?? "HEAD"
        link = withTransaction(db, () => {
          checkCurrent()
          patch(db, "t3_thread_links", link.id, {
            dispatch_base_ref: baseRef,
            dispatch_engine_json: JSON.stringify(engine),
            sync_state: "dispatching",
            last_error: null,
            updated_at: now(),
          })
          event(c, "t3.retry", task.id, { dispatchCode: link.dispatchCode, baseRef }, streamId, link.id)
          return binding(db, streamId)
        })
      } else throw new T3Error("未查到该派发编号，请核对 T3 后重试")
      if (!link.t3ThreadId) {
        const title = stream.kind === "main" ? task.title : task.title + " · " + stream.title
        await bindThread(db, task.id, link, { title, body })
        link = binding(db, streamId)
      }
    } else if (operation.type === "send" && preview) {
      if (!link.t3ThreadId) return conflict("派发尚未确认，请先同步")
      const body = handoff(db, preview, operation.message)
      event(c, "t3.send_attempt", task.id, {}, streamId, link.id)
      sending = true
      await sendThread(link.t3ThreadId, body)
      sending = false
      event(
        c,
        "t3.send",
        task.id,
        {
          message: operation.message,
          stageRevision: stream.stageRevision,
          previousRunId: link.latestRunId,
        },
        streamId,
        link.id,
      )
    } else if (!link.t3ThreadId) {
      if (!(await bindThread(db, task.id, link)))
        throw new T3Error("未查到该派发编号，请核对 T3 后重试")
      link = binding(db, streamId)
    }
    await refresh(db, task.id, link)
  } catch (error) {
    if (!(error instanceof T3Error)) throw error
    if (!db.isOpen) return task.id
    const state = link.t3ThreadId ? "stale" : "error"
    const message = sending ? error.message + "，请先在 T3 核实续发结果" : error.message
    if (state !== link.syncState || message !== link.lastError) {
      withTransaction(db, () => {
        patch(db, "t3_thread_links", link.id, {
          sync_state: state,
          last_error: message,
          updated_at: now(),
        })
        event(bridge(db), "t3." + state, task.id, { message }, streamId, link.id)
      })
    }
    if (sending) conflict(message)
  } finally {
    active.delete(streamId)
  }
  return task.id
}

export function startT3Sync(db: DB) {
  let stopped = false
  let timer: NodeJS.Timeout
  async function tick() {
    const records = rows<{ streamId: string }>(
      db,
      `SELECT l.stream_id FROM t3_thread_links l JOIN task_work_streams s ON l.stream_id=s.id
       JOIN nodes n ON n.id=s.task_node_id
       WHERE l.detached_at IS NULL AND l.is_stage_writer=1 AND s.cancelled_at IS NULL
       AND n.archived_at IS NULL AND n.status!='completed' AND s.handoff_ready_at IS NULL`,
    )
    for (const row of records) {
      if (stopped) return
      try {
        await operateT3(bridge(db), row.streamId, { type: "sync" })
      } catch (error) {
        console.error("T3 同步失败", error)
      }
    }
    if (!stopped) timer = setTimeout(tick, 15000).unref()
  }
  void tick()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
