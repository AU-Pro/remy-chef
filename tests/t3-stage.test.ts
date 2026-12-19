import assert from "node:assert/strict"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { it } from "node:test"
import { stageReport, stages, TaskExecution, type StageReport } from "../packages/shared/src"
import { agentTools } from "../apps/server/src/agent-tools"
import { withTransaction, type DB } from "../apps/server/src/db"
import { context, node } from "../apps/server/src/domain/model"
import { transition } from "../apps/server/src/domain/stages"
import { reportStage } from "../apps/server/src/domain/t3"
import { fileSetup, png, setup, snapshot } from "./support"

function agent(db: DB) {
  return context(db, { actorKind: "agent", actorId: "t3", source: "remy-agent" })
}

function report(db: DB, input: StageReport) {
  return withTransaction(db, () => reportStage(agent(db), stageReport.parse(input)))
}

it("独立批次版本、必需批次聚合、双轨映射、测试门槛和退回重跑", async (t) => {
  const { db, req, make } = setup(t)
  const p = await req("POST", "/projects", { name: "Remy" }, 201)
  await req("PUT", "/projects/" + p.id + "/board-mode", { mode: "custom" })
  const task = await make("task", "交付", p.id)
  const read = async () => TaskExecution.parse(await req("GET", "/tasks/" + task.id + "/t3"))
  const batch = async (title: string, required?: boolean) =>
    TaskExecution.parse(
      await req("POST", "/tasks/" + task.id + "/batches", { title, required }, 201),
    )
  const next = async (index: number) => {
    const s = (await read()).streams[index]
    const target = stages[stages.indexOf(s.stage) + 1]
    assert.ok(target && target !== "completed")
    return report(db, {
      taskId: task.id,
      streamId: s.id,
      eventId: s.id + "-" + s.stageRevision,
      expectedStageRevision: s.stageRevision,
      roundNo: s.roundNo,
      summary: s.title + "已完成" + s.stage,
      toStage: target,
      evidence: { tests: ["通过"] },
    })
  }
  const placements = async (stage: string, global: string) => {
    const board = await req("GET", "/board?track=project&filter=" + p.id)
    const local = board.columns.find((item: { boundStages: string[] }) =>
      item.boundStages.includes(stage),
    )
    const card = board.tasks[0]
    assert.equal(card.stage, stage)
    assert.equal(card.globalBoardColumnId, global)
    assert.equal(card.boardColumnId, local.id)
    assert.notEqual(card.boardColumnId, global)
    assert.equal((await req("GET", "/canvas?space=" + p.id)).nodes[0].stage, stage)
  }

  for (let i = 0; i < 3; i++) {
    const receipt = await next(0)
    assert.equal(receipt.stageRevision, i + 2)
    assert.equal(receipt.duplicate, false)
  }
  await placements("coding", "global_build")
  assert.equal((await batch("可选", false)).stage, "coding")
  const execution = await batch("数据库")
  const required = execution.streams[2]
  assert.equal(required.required, 1)
  assert.equal(execution.streams[0].stage, "coding")
  assert.equal(execution.streams[0].stageRevision, 4)
  await placements("clarify", "global_inbox")
  await next(2)
  await placements("plan", "global_plan")
  await next(0)
  await next(0)
  const before = snapshot(db)
  await assert.rejects(next(0), /必需批次/)
  await req(
    "POST",
    "/streams/" + task.streamId + "/stage",
    { action: "advance", expectedStageRevision: 6 },
    409,
  )
  assert.deepEqual(snapshot(db), before)
  for (let i = 0; i < 4; i++) await next(2)
  await placements("testing", "global_build")
  await req("POST", "/streams/" + required.id + "/stage", {
    action: "advance",
    expectedStageRevision: 6,
  })
  const ready = await read()
  assert.ok(ready.streams[2].handoffReadyAt)
  assert.equal(ready.history.at(-1)?.action, "batch_ready")
  assert.equal(ready.stage, "testing")
  await req(
    "POST",
    "/streams/" + required.id + "/stage",
    { action: "accept", expectedStageRevision: 7 },
    409,
  )
  await next(0)
  await placements("human_accept", "global_accept")
  assert.equal(node(db, task.id).status, "open")
  await req("POST", "/tasks/" + task.id + "/batches", { title: "迟到" }, 409)
  for (const action of ["accept", "return"] as const)
    assert.throws(() =>
      transition(agent(db), task.streamId, { action, expectedStageRevision: 7, reason: "禁止" }),
    )
  const returned = await req("POST", "/streams/" + task.streamId + "/stage", {
    action: "return",
    expectedStageRevision: 7,
    reason: "回归测试缺失",
  })
  assert.deepEqual([returned.stage, returned.stageRevision, returned.roundNo], ["plan", 8, 2])
  const history = (await read()).history
  assert.equal(history.at(-1)?.summary, "回归测试缺失")
  assert.deepEqual(history.at(-2)?.evidence, { tests: ["通过"] })
  for (let i = 0; i < 5; i++) await next(0)
  await req("POST", "/streams/" + task.streamId + "/stage", {
    action: "accept",
    expectedStageRevision: 13,
  })
  await placements("completed", "global_done")
  await assert.rejects(next(1), /已完成/)
})

it("回报按来源和事件去重，拒绝错线、过期、跳步和越权，失败时整笔回滚", async (t) => {
  const { db, make, req } = setup(t)
  const topic = await make("proposal", "想法")
  const task = await req(
    "POST",
    "/evolution/quick-task",
    { sourceId: topic.id, title: "任务" },
    201,
  )
  const other = await make("task", "其他")
  const input: StageReport = {
    taskId: task.id,
    streamId: task.streamId,
    eventId: "evt-1",
    roundNo: 1,
    expectedStageRevision: 1,
    toStage: "plan",
    summary: "已澄清",
    evidence: { url: "a", file: "b" },
  }
  assert.equal(stageReport.safeParse({ ...input, toStage: "completed" }).success, false)
  assert.equal(stageReport.safeParse({ ...input, action: "accept" }).success, false)
  db.prepare("UPDATE nodes SET last_progress_at='2001-01-01' WHERE id=?").run(topic.id)
  const before = snapshot(db)
  for (const patch of [
    { taskId: other.id },
    { roundNo: 2 },
    { expectedStageRevision: 2 },
    { toStage: "coding" as const },
  ])
    assert.throws(() => report(db, { ...input, ...patch }))
  db.exec(
    "CREATE TRIGGER stage_fault BEFORE INSERT ON stage_history BEGIN SELECT RAISE(ABORT,'failed history'); END",
  )
  assert.throws(() => report(db, input), /failed history/)
  assert.deepEqual(snapshot(db), before)
  db.exec("DROP TRIGGER stage_fault")
  const first = report(db, input)
  assert.equal(node(db, task.id).t3Summary, input.summary)
  assert.notEqual(node(db, topic.id).lastProgressAt, "2001-01-01")
  report(db, { ...input, eventId: "evt-2", expectedStageRevision: 2, toStage: "review_plan" })
  const saved = snapshot(db)
  assert.deepEqual(report(db, { ...input, evidence: { file: "b", url: "a" } }), {
    ...first,
    duplicate: true,
  })
  assert.throws(() => report(db, { ...input, summary: "重复但不一致" }))
  assert.throws(() => report(db, { ...input, eventId: "evt-3" }), /最新版/)
  assert.deepEqual(snapshot(db), saved)
  const evidence = db
    .prepare(
      `SELECT h.evidence_json FROM stage_history h JOIN activity_events e ON e.id=h.activity_event_id
     WHERE e.source='remy-agent' AND e.source_event_key='evt-1'`,
    )
    .get()
  assert.deepEqual(JSON.parse(String(evidence?.evidence_json)), input.evidence)
})

it("回报摘要和嵌套证据落库前替换路径，按原始内容判定重复和冲突", async (t) => {
  const { db, make, req, upload, mediaDir } = fileSetup(t, "演练 [图片]+ (1)/archive.data")
  const { url } = await (await upload(png)).json()
  const file = join(mediaDir, url.slice(-36) + ".png")
  const task = await make("task", "跟进设计稿")
  db.prepare(`INSERT INTO t3_thread_links(id, stream_id, t3_thread_id, is_stage_writer)
    VALUES('link', ?, 'thread', 1)`).run(task.streamId)
  const input: StageReport = {
    taskId: task.id, streamId: task.streamId, eventId: "media",
    roundNo: 1, expectedStageRevision: 1, toStage: "plan",
    summary: "已检查 " + file + " 和 " + pathToFileURL(file).href + "。",
    evidence: { tests: [{ screenshot: "file://" + file }, pathToFileURL(file).href], passed: true },
  }
  const first = report(db, input)
  const before = snapshot(db)
  assert.deepEqual(report(db, input), { ...first, duplicate: true })
  assert.deepEqual(report(db, { ...input, evidence: { passed: true, tests: [{ screenshot: "file://" + file }, pathToFileURL(file).href] } }),
    { ...first, duplicate: true })
  const summary = "已检查 " + url + " 和 " + url + "。"
  const evidence = { tests: [{ screenshot: url }, url], passed: true }
  for (const change of [{ summary }, { evidence }, { summary: input.summary.replace(".png", ".jpg") }])
    assert.throws(() => report(db, { ...input, ...change }), /eventId/)
  assert.deepEqual(snapshot(db), before)
  const execution = TaskExecution.parse(await req("GET", "/tasks/" + task.id + "/t3"))
  assert.equal(execution.links[0].lastSummary, summary)
  assert.equal(execution.history.at(-1)?.summary, summary)
  assert.deepEqual(execution.history.at(-1)?.evidence, evidence)
  const detail = await req("GET", "/nodes/" + task.id)
  const board = await req("GET", "/board?track=global&filter=all")
  const list = agentTools.find((tool) => tool.command === "nodes list")!.cli(db, {}) as { t3Summary: string }[]
  for (const item of [detail.node, board.tasks[0], list[0]]) assert.equal(item.t3Summary, summary)
  assert.ok(!JSON.stringify([before, detail, execution, board, list]).includes(mediaDir))
  assert.ok(!JSON.stringify(before).includes(pathToFileURL(mediaDir).href))
  const payload = db.prepare("SELECT payload_json FROM activity_events WHERE source_event_key='media'").get()
  const saved = JSON.parse(String(payload?.payload_json))
  assert.equal(saved.report.summary, summary)
  assert.deepEqual(saved.report.evidence, evidence)
  assert.match(saved.reportDigest, /^[0-9a-f]{64}$/)
})
