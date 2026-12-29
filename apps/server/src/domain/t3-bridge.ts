import { randomUUID } from "node:crypto"
import { isAbsolute } from "node:path"
import type { z } from "zod"
import {
  DEFAULT_T3_ENGINE, normalizeT3Engine, WORKFLOW_MODE_DIRECTIVES,
  type ExecutionStream, type HandoffPreview, type streamDispatch, type T3Engine, type WorkNode,
} from "@remy/shared"
import { now, patch, rows, run, withTransaction, type DB } from "../db"
import { conflict, context, event, inActiveProject, invalid, node, Problem, stale, type Context } from "./model"
import { binding, buildHandoffPreview, pendingImageAttempt, previewHandoff, type Binding } from "./t3-handoff"
import { deliverImages, imageMarker } from "./t3-images"
import { getStream } from "./stages"
import {
  checkBranch,
  findThread,
  handoff,
  localEnvironment,
  sendThread,
  showThread,
  showThreadMessages,
  startThread,
  T3Error,
  T3EnvironmentError,
  threadEnvironment,
  verifyTarget,
} from "./t3-cli"
import { resolveProject, type T3Target } from "./t3-projects"

type Dispatch = z.infer<typeof streamDispatch>

type Operation =
  | { type: "dispatch"; input: Dispatch }
  | { type: "send"; message: string; expectedVersion?: string }
  | { type: "sync"; confirmedRequestId?: string }

function workspace(input: Dispatch, link?: Binding) {
  const worktree = input.worktree ?? (link?.dispatchWorktree !== 0)
  const branch = input.branch === undefined ? link?.dispatchBranch : input.branch
  return {
    dispatch_worktree: Number(worktree),
    dispatch_base_ref: worktree ? input.baseRef ?? link?.dispatchBaseRef ?? "HEAD" : null,
    dispatch_branch: worktree ? branch || null : null,
  }
}

function reserve(
  c: Context, task: WorkNode, streamId: string, options: ReturnType<typeof workspace>,
  target: T3Target,
  engine: T3Engine,
) {
  const code = "remy-" + randomUUID().slice(0, 8)
  const linkId = c.newId("thread")
  run(
    c.db,
    `INSERT INTO t3_thread_links(id,stream_id,dispatch_code,environment_id,dispatch_project,
      dispatch_directory,dispatch_worktree,dispatch_base_ref,dispatch_branch,dispatch_engine_json,is_stage_writer,sync_state)
      VALUES(?,?,?,?,?,?,?,?,?,?,1,'dispatching')`,
    linkId, streamId, code, target.environment, target.project, target.directory,
    options.dispatch_worktree, options.dispatch_base_ref, options.dispatch_branch,
    JSON.stringify(engine),
  )
  event(c, "t3.dispatch", task.id, { dispatchCode: code, baseRef: options.dispatch_base_ref }, streamId, linkId)
  return binding(c.db, streamId)
}

async function originalTarget(link: Binding) {
  const project = link.dispatchProject
  if (!project) throw new T3Error("缺少原派发项目，请先在 T3 核对会话")
  // v4 stored the original absolute path instead of a project ID.
  const target = await resolveProject({
    id: isAbsolute(project) ? null : project,
    path: isAbsolute(project) ? project : link.dispatchDirectory,
    environment: link.environmentId,
  })
  return { ...link, dispatchProject: target.project, dispatchDirectory: target.directory, environmentId: target.environment }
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
  const lookup = () => findThread(project, code, link.environmentId)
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
        link.dispatchWorktree ? link.dispatchBaseRef ?? "HEAD" : null,
        link.dispatchBranch,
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
  if (ref.projectId && ref.projectId !== project) throw new T3Error("T3 返回了其他项目的会话")
  const environment = threadEnvironment(ref) ?? (started ? link.environmentId : null)
  if (link.environmentId && environment !== link.environmentId)
    throw new T3Error("T3 环境与项目配置不一致")
  recordBinding(db, taskId, link, ref.threadId, environment, checkCurrent)
  return true
}

function recordBinding(
  db: DB, taskId: string, link: Binding, id: string, environment: string | null, checkCurrent?: () => void,
) {
  const { dispatchCode: code, dispatchProject: project } = link
  withTransaction(db, () => {
    checkCurrent?.()
    getStream(db, link.streamId)
    if (binding(db, link.streamId)?.id !== link.id) throw new T3Error("T3 绑定已变更，请重新核对")
    // Deleted projects still own their original threads.
    if (db.prepare(`SELECT 1 FROM t3_thread_links WHERE detached_at IS NULL AND id<>?
        AND t3_thread_id=? AND (environment_id=? OR environment_id IS NULL)`).get(link.id, id, environment))
      throw new T3Error("该 T3 会话已关联其他执行线，请核对派发编号")
    patch(db, "t3_thread_links", link.id, {
      t3_thread_id: id,
      dispatch_project: project,
      dispatch_directory: link.dispatchDirectory,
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
}

async function reconcileImages(c: Context, taskId: string, link: Binding, confirmedRequestId?: string) {
  const { db } = c
  const attempt = pendingImageAttempt(db, link)
  if (confirmedRequestId && (!attempt?.threadId || attempt.clientRequestId !== confirmedRequestId))
    conflict("这次续发已核对或编号已变更，请刷新预览")
  if (!attempt) return false
  const unknown = new T3Error(`图片派发结果未知，请重新核对。核对标记为 ${attempt.clientRequestId}`)
  try {
    const original = await originalTarget(link)
    if (!attempt.threadId) {
      if (link.t3ThreadId || attempt.clientRequestId !== link.dispatchCode ||
          !(await bindThread(db, taskId, original))) throw unknown
    } else {
      if (attempt.threadId !== link.t3ThreadId) throw unknown
      await showThreadMessages(attempt.threadId, original.environmentId, original.dispatchProject, "100", undefined, {
        marker: imageMarker(attempt.clientRequestId), attachments: attempt.attachments, confirmed: !!confirmedRequestId,
      })
      withTransaction(db, () => {
        const current = binding(db, link.streamId)
        if (current?.id !== link.id || current.t3ThreadId !== attempt.threadId ||
            current.environmentId !== link.environmentId || current.dispatchProject !== link.dispatchProject ||
            pendingImageAttempt(db, current)?.clientRequestId !== attempt.clientRequestId) throw unknown
        event(confirmedRequestId ? c : bridge(db), "t3.send", taskId, {
          clientRequestId: attempt.clientRequestId, stageRevision: attempt.stageRevision,
          previousRunId: attempt.previousRunId,
        }, link.streamId, link.id)
      })
    }
    return true
  } catch (error) {
    if (confirmedRequestId && error instanceof T3Error)
      conflict("无法核实原会话中的用户消息或附件顺序，请重新核对")
    if (error instanceof T3Error) throw unknown
    throw error
  }
}

async function submitImages(
  c: Context, link: Binding, preview: HandoffPreview, version: string,
  title: string, body: string, requestId: string,
) {
  let threadId
  try {
    threadId = await deliverImages(c, link, preview, version, title, body, requestId)
  } catch (error) {
    if (!(error instanceof T3Error) || !c.db.isOpen || !(await reconcileImages(c, preview.taskId, link))) throw error
    return
  }
  if (!link.t3ThreadId) recordBinding(c.db, preview.taskId, link, threadId, link.environmentId)
  else event(c, "t3.send", preview.taskId, {
    clientRequestId: requestId, stageRevision: preview.stream.stageRevision, previousRunId: link.latestRunId,
  }, link.streamId, link.id)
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
  const snapshot = await showThread(id, link.dispatchProject)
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
  const confirmedRequestId = operation.type === "sync" ? operation.confirmedRequestId : undefined
  if (confirmedRequestId && c.actor.actorKind !== "human") conflict("仅可由用户确认已收到图片")
  if (active.has(streamId)) {
    if (confirmedRequestId || (operation.type === "dispatch" && operation.input.expectedVersion))
      conflict("正在与 T3 通信，请稍后核对")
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
  if (preview?.pendingRequestId) conflict("图片派发结果未知，请先重新核对")
  const withImages = !!preview?.images.length
  if (withImages && !expected) conflict("派发参考图需要先核对最新预览")
  if (operation.type !== "sync" && (task.status !== "open" || stream.handoffReadyAt))
    conflict("仅可为开放且尚未交付的执行线人工派发或续发")
  if (!link && (operation.type !== "dispatch" || operation.input.retry))
    return conflict("请先派发执行线")
  // Legacy callers can omit the version, but must still resolve an uncertain delivery first.
  if (operation.type === "send" && preview?.mode !== "send") conflict("会话状态尚未确认，请先同步核对。")
  let sendState: "ready" | "sending" | "sent" = "ready"
  busy.set(db, active)
  active.add(streamId)
  try {
    const currentVersion = () => previewHandoff(db, task.id, streamId).version
    const checkCurrent = () => {
      if (currentVersion() !== preview?.version) stale()
    }
    if (operation.type === "dispatch" && preview && !link?.t3ThreadId) {
      const input = operation.input
      const engine = normalizeT3Engine(input.engine ?? link?.dispatchEngine ?? DEFAULT_T3_ENGINE)
      const options = workspace(input, link)
      if (!link && options.dispatch_worktree && input.branch) await checkBranch(input.branch)
      const body = handoff(db, preview, input.message)
      // The CLI lookup can take seconds. Re-read after it returns, while
      // holding the reservation transaction, before starting any work.
      let reservedVersion = ""
      if (!link) {
        const config = preview.configuration
        if (preview.issue || !config) return invalid(preview.issue ?? "请指定 T3 项目")
        if (input.registerProject && config.t3ProjectId) return invalid("请先核对指定的 T3 项目 ID")
        const target = await resolveProject({
          id: config.t3ProjectId ?? null, path: config.localPath ?? null, environment: config.t3EnvironmentId ?? null,
        }, { title: config.name, confirmed: input.registerProject, checkCurrent })
        link = withTransaction(db, () => {
          checkCurrent()
          const reserved = reserve(c, task, streamId, options, target, engine)
          if (withImages) reservedVersion = currentVersion()
          return reserved
        })
      } else {
        const original = await originalTarget(link)
        if (await bindThread(db, task.id, original, undefined, checkCurrent)) {
          link = binding(db, streamId)
        } else if (input.retry && link.syncState === "error") {
          if (options.dispatch_worktree && input.branch) await checkBranch(input.branch)
          // Older path-only reservations did not record the local environment.
          if (!link.environmentId && !isAbsolute(link.dispatchProject!))
            return invalid("无法确认原派发环境，请先在 T3 核对会话")
          await verifyTarget(original.dispatchProject, original.environmentId, link.dispatchCode!)
          link = withTransaction(db, () => {
            checkCurrent()
            patch(db, "t3_thread_links", link.id, {
              ...options,
              dispatch_engine_json: JSON.stringify(engine),
              dispatch_project: original.dispatchProject,
              dispatch_directory: original.dispatchDirectory,
              environment_id: original.environmentId,
              sync_state: "dispatching",
              last_error: null,
              updated_at: now(),
            })
            event(c, "t3.retry", task.id, { dispatchCode: link.dispatchCode, baseRef: options.dispatch_base_ref }, streamId, link.id)
            if (withImages) reservedVersion = currentVersion()
            return binding(db, streamId)
          })
        } else throw new T3Error("未查到该派发编号，请核对 T3 后重试")
      }
      if (!link.t3ThreadId) {
        const title = stream.kind === "main" ? task.title : task.title + " · " + stream.title
        if (withImages) {
          const directive = WORKFLOW_MODE_DIRECTIVES[engine.workflowMode]
          await submitImages(c, link, preview, reservedVersion, title,
            directive ? directive + "\n\n" + body : body, link.dispatchCode!)
        } else await bindThread(db, task.id, link, { title, body })
        link = binding(db, streamId)
      }
    } else if (operation.type === "send" && preview) {
      if (!link.t3ThreadId) return conflict("派发尚未确认，请先同步")
      const body = handoff(db, preview, operation.message)
      localEnvironment(link.environmentId)
      if (withImages) {
        const original = await originalTarget(link)
        const clientRequestId = randomUUID()
        const reservedVersion = withTransaction(db, () => {
          checkCurrent()
          event(c, "t3.send_attempt", task.id, { clientRequestId }, streamId, link.id)
          return currentVersion()
        })
        await submitImages(c, original, preview, reservedVersion, "", body, clientRequestId)
      } else {
        event(c, "t3.send_attempt", task.id, {}, streamId, link.id)
        sendState = "sending"
        await sendThread(link.t3ThreadId, body)
        getStream(db, streamId)
        event(c, "t3.send", task.id, {
          message: operation.message,
          stageRevision: stream.stageRevision,
          previousRunId: link.latestRunId,
        }, streamId, link.id)
      }
      sendState = "sent"
    } else if (await reconcileImages(c, task.id, link, confirmedRequestId)) {
      link = binding(db, streamId)
    } else if (!link.t3ThreadId) {
      if (!(await bindThread(db, task.id, await originalTarget(link))))
        throw new T3Error("未查到该派发编号，请核对 T3 后重试")
      link = binding(db, streamId)
    }
    await refresh(db, task.id, link)
  } catch (error) {
    if (!(error instanceof T3Error)) throw error
    if (!db.isOpen) return task.id
    if (!link || (operation.type === "dispatch" && operation.input.retry && link.syncState !== "dispatching" &&
        error instanceof T3EnvironmentError))
      return invalid(error.message)
    if (withImages && operation.type === "send" && sendState === "ready" && !pendingImageAttempt(db, link))
      return conflict(error.message)
    const state = link.t3ThreadId ? "stale" : "error"
    const message = sendState === "sending" ? error.message + "，请先在 T3 核实续发结果" : error.message
    if (state !== link.syncState || message !== link.lastError) {
      withTransaction(db, () => {
        getStream(db, streamId)
        patch(db, "t3_thread_links", link.id, {
          sync_state: state,
          last_error: message,
          updated_at: now(),
        })
        event(bridge(db), "t3." + state, task.id, { message }, streamId, link.id)
      })
    }
    if (operation.type === "send" && sendState !== "sent") {
      if (withImages) throw new Problem(409, "t3_delivery_unknown", message)
      conflict(message)
    }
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
       AND n.archived_at IS NULL AND ${inActiveProject("n")} AND n.status!='completed' AND s.handoff_ready_at IS NULL`,
    )
    for (const row of records) {
      if (stopped) return
      try {
        await operateT3(bridge(db), row.streamId, { type: "sync" })
      } catch (error) {
        if (error instanceof Problem && error.status === 404) continue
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
