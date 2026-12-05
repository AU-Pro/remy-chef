import {
  stages,
  type Stage,
  type StageCommand,
  type WorkNode,
} from "@remy/shared"
import { now, run } from "../db"
import { conflict, event, missing, node, stale, type Context } from "./model"
import { mapStage } from "./placement"

type Transition = {
  action: StageCommand["action"]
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
export function writeHistory(
  c: Context,
  task: WorkNode,
  from: Stage | null,
  action: string,
  summary: string | null,
) {
  const eventId = event(
    c,
    "stage." + action,
    task.id,
    { from, to: task.stage, roundNo: task.roundNo, summary },
    task.streamId,
  )
  run(
    c.db,
    "INSERT INTO stage_history(id,stream_id,round_no,stage_revision,from_stage,to_stage,action,summary,activity_event_id) VALUES(?,?,?,?,?,?,?,?,?)",
    c.newId("history"),
    task.streamId,
    task.roundNo,
    task.stageRevision,
    from,
    task.stage,
    action,
    summary,
    eventId,
  )
}
export function transition(c: Context, stream: string, cmd: StageCommand) {
  const owner = c.db
    .prepare(
      "SELECT task_node_id FROM task_work_streams WHERE id=? AND kind='main' AND cancelled_at IS NULL",
    )
    .get(stream)
  if (!owner) return missing("活动主线不存在")
  const task = node(c.db, String(owner.task_node_id))
  if (task.stageRevision !== cmd.expectedStageRevision) stale(task)
  if (task.status === "snoozed") conflict("请先解冻 Task")
  const rule = transitions
    .get(task.stage!)
    ?.find((t) => t.action === cmd.action)
  if (!rule || (cmd.toStage && cmd.toStage !== rule.target))
    return conflict("当前阶段不能执行此操作")
  if (cmd.action !== "advance" && c.actor.actorKind !== "human")
    conflict("此操作需要人工确认")
  if (cmd.action === "return" && !cmd.reason?.trim()) conflict("请填写退回原因")
  const clock = now()
  run(
    c.db,
    "UPDATE task_work_streams SET stage=?,stage_revision=stage_revision+1,round_no=round_no+?,updated_at=? WHERE id=?",
    rule.target,
    Number(cmd.action === "return"),
    clock,
    stream,
  )
  run(
    c.db,
    "UPDATE nodes SET status=?,completed_at=?,last_progress_at=?,updated_at=? WHERE id=?",
    rule.target === "completed" ? "completed" : "open",
    rule.target === "completed" ? clock : null,
    clock,
    clock,
    task.id,
  )
  mapStage(c.db, task, rule.target)
  const updated = node(c.db, task.id)
  writeHistory(c, updated, task.stage, rule.history, cmd.reason?.trim() || null)
  return updated
}
