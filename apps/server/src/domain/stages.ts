import {
  stageNames,
  stages,
  type ExecutionStream,
  type Stage,
  type StageCommand,
  type StageReport,
  type WorkNode,
} from "@remy/shared"
import { now, rows, run, type DB } from "../db"
import { columns, conflict, event, inActiveProject, missing, node, stale, type Context } from "./model"
import { custom, mapStage } from "./placement"

// A move back is inferred by the board and isn't a public stage command.
export type TransitionAction = StageCommand["action"] | "moveBack"
type Transition = {
  action: TransitionAction
  target: Stage
  history: string
}
const transitions = new Map<Stage, Transition[]>(
  stages.map((stage, index) => [
    stage,
    stage === "completed"
      ? []
      : stage === "human_accept"
        ? [
            { action: "return", target: "plan", history: "returned" },
            { action: "accept", target: "completed", history: "accept" },
          ]
        : [{ action: "advance", target: stages[index + 1], history: "passed" }],
  ]),
)

export function getStream(db: DB, id: string) {
  return (
    rows<ExecutionStream>(
      db,
      `SELECT s.* FROM task_work_streams s JOIN nodes n ON n.id=s.task_node_id
       WHERE s.id=? AND s.cancelled_at IS NULL AND ${inActiveProject("n")}`,
      id,
    )[0] ?? missing("执行线不存在")
  )
}

type ReportSource = { report: StageReport; reportDigest?: string }
type HistoryTarget = Pick<WorkNode, "id" | "streamId" | "stage" | "stageRevision" | "roundNo">

export function writeHistory(
  c: Context,
  task: HistoryTarget,
  from: Stage | null,
  action: string,
  summary: string | null,
  source?: ReportSource,
) {
  const report = source?.report
  const link = c.db
    .prepare(
      "SELECT id FROM t3_thread_links WHERE stream_id=? AND is_stage_writer=1 AND detached_at IS NULL",
    )
    .get(task.streamId)
  const eventId = event(
    c,
    "stage." + action,
    task.id,
    { from, to: task.stage, roundNo: task.roundNo, summary, ...source },
    task.streamId,
    link ? String(link.id) : null,
  )
  run(
    c.db,
    `INSERT INTO stage_history(id,stream_id,round_no,stage_revision,from_stage,to_stage,action,summary,evidence_json,activity_event_id)
     VALUES(?,?,?,?,?,?,?,?,?,?)`,
    c.newId("history"),
    task.streamId,
    task.roundNo,
    task.stageRevision,
    from,
    task.stage,
    action === "complete" ? "entered" : action,
    summary,
    report?.evidence === undefined ? null : JSON.stringify(report.evidence),
    eventId,
  )
  // Local movement, undo and direct completion do not acknowledge a T3 run.
  if (link && action !== "entered" && action !== "complete") {
    run(
      c.db,
      `UPDATE t3_thread_links SET awaiting_report=0,
        sync_state=CASE WHEN sync_state='stage_pending' THEN 'synced' ELSE sync_state END,
        last_summary=coalesce(?,last_summary), updated_at=? WHERE id=?`,
      report?.summary ?? null,
      now(),
      link.id,
    )
  }
}

export function transition(
  c: Context,
  streamId: string,
  cmd: Omit<StageCommand, "action"> & { action: TransitionAction },
  source?: ReportSource | "board",
) {
  const submission = source === "board" ? undefined : source
  const report = submission?.report
  const stream = getStream(c.db, streamId)
  const task = node(c.db, stream.taskNodeId)
  if (report && report.taskId !== task.id) conflict("执行线不属于该 Task")
  if (
    stream.stageRevision !== cmd.expectedStageRevision ||
    (report && report.roundNo !== stream.roundNo)
  )
    stale(stream)
  if (task.status === "snoozed") conflict("请先解冻 Task")
  if (task.status !== "open" || stream.handoffReadyAt) conflict("任务已完成或批次已交付")
  // A required batch can make the card look earlier than the main stream.
  // Never rewind a hidden main stage on the strength of that projection.
  let rule = transitions.get(stream.stage)?.find((t) => t.action === cmd.action)
  if (cmd.action === "complete" && stream.stage !== "completed")
    rule = { action: "complete", target: "completed", history: "complete" }
  if (
    cmd.action === "moveBack" && source === "board" && cmd.toStage &&
    task.stage === stream.stage &&
    stages.indexOf(stream.stage) < stages.indexOf("human_accept") &&
    stages.indexOf(cmd.toStage) < stages.indexOf(stream.stage)
  ) {
    rule = { action: "moveBack", target: cmd.toStage, history: "entered" }
  }
  if (!rule) return conflict("当前阶段不能执行此操作")
  const target = cmd.toStage ?? rule.target
  if (target !== rule.target) {
    // A card may show an earlier batch stage. Only the actual main stream and
    // its entire dispatch history (including detached links) govern a jump.
    const targetIndex = stages.indexOf(target)
    const canJump =
      source === "board" &&
      c.actor.actorKind === "human" &&
      stream.kind === "main" &&
      cmd.action === "advance" &&
      targetIndex > stages.indexOf(stream.stage) &&
      targetIndex <= stages.indexOf("human_accept") &&
      !c.db.prepare("SELECT 1 FROM t3_thread_links WHERE stream_id=?").get(stream.id)
    if (!canJump) conflict("当前阶段不能执行此操作")
  }
  if (cmd.action !== "advance" && (c.actor.actorKind !== "human" || stream.kind !== "main"))
    conflict("此操作需要在主线人工确认")
  if (cmd.action === "return" && !cmd.reason?.trim()) conflict("请填写退回原因")

  const ready = stream.kind === "batch" && target === "human_accept"
  if (stream.kind === "main" && ["human_accept", "completed"].includes(target)) {
    const pending = c.db
      .prepare(
        `SELECT title FROM task_work_streams WHERE task_node_id=? AND kind='batch'
       AND required=1 AND cancelled_at IS NULL AND handoff_ready_at IS NULL LIMIT 1`,
      )
      .get(task.id)
    if (pending) conflict(`请先交付必需批次「${pending.title}」，再完成主线整合测试`)
  }

  if (cmd.action === "complete") {
    if (report || task.nodeKind !== "task" || task.streamId !== stream.id ||
        task.stage !== stream.stage || task.cryoOverride === "frozen" || task.completedAt)
      conflict("主线与卡片状态不一致，无法直接完成")
    const global = columns(c.db, null)
    const local = custom(c.db, task.projectId) ? columns(c.db, task.projectId) : global
    for (const [template, current] of [[global, task.globalBoardColumnId], [local, task.boardColumnId]] as const) {
      if (!template.some((column) => column.id === current)) conflict("卡片所在列已变化")
    }
  }

  const clock = now()
  const roundNo = stream.roundNo + Number(cmd.action === "return")
  run(
    c.db,
    `UPDATE task_work_streams SET stage=?,stage_revision=stage_revision+1,round_no=?,
       handoff_ready_at=?,updated_at=? WHERE id=?`,
    target,
    roundNo,
    ready ? clock : null,
    clock,
    stream.id,
  )
  run(
    c.db,
    "UPDATE nodes SET status=?,completed_at=?,last_progress_at=?,updated_at=? WHERE id=?",
    target === "completed" ? "completed" : "open",
    target === "completed" ? clock : null,
    clock,
    clock,
    task.id,
  )
  let summary = cmd.reason?.trim() || null
  if (cmd.action === "moveBack") summary = `从${stageNames[stream.stage]}拖回${stageNames[target]}`
  if (cmd.action === "complete") summary = `从${stageNames[stream.stage]}直接完成`
  writeHistory(
    c,
    { id: task.id, streamId, roundNo, stageRevision: stream.stageRevision + 1, stage: target },
    stream.stage,
    ready ? "batch_ready" : rule.history,
    summary,
    submission,
  )
  const updated = node(c.db, task.id)
  if (updated.stage === task.stage) return updated
  mapStage(c.db, task, updated.stage!)
  return node(c.db, task.id)
}
