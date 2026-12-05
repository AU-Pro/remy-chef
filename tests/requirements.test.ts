import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { setup, snapshot } from "./support"
describe("4 · 需求人工完结与归档子项", () => {
  it("零子项、部分完成、最后验收、确认竞态以及来源原子完结", async (t) => {
    const { db, req, make } = setup(t)
    const a = await make("idea", "甲"),
      b = await make("proposal", "乙")
    const r = await req(
      "POST",
      "/evolution/merge",
      { sourceIds: [a.id, b.id], title: "收敛需求" },
      201,
    )
    const child = (title: string) =>
      req("POST", "/requirements/" + r.id + "/tasks", { title }, 201)
    const finish = (status: number) =>
      req("POST", "/requirements/" + r.id + "/complete", {}, status)
    await finish(409)
    const work = await child("交付"),
      archived = await child("暂缓")
    for (let revision = 1; revision <= 7; revision++)
      await req("POST", "/streams/" + work.streamId + "/stage", {
        expectedStageRevision: revision,
        action: revision === 7 ? "accept" : "advance",
      })
    await finish(409)
    await req("DELETE", "/nodes/" + archived.id)
    const read = () => req("GET", "/nodes/" + r.id)
    assert.equal((await read()).canComplete, true)
    assert.equal((await read()).node.status, "open")
    const late = await child("补充复核")
    await finish(409)
    await req("DELETE", "/nodes/" + late.id)
    db.prepare(
      "CREATE TRIGGER simulate_failure BEFORE UPDATE OF status ON nodes WHEN NEW.id='" +
        b.id +
        "' BEGIN SELECT RAISE(ABORT,'test rollback'); END",
    ).run()
    const before = snapshot(db)
    const injectedError = t.mock.method(console, "error", () => {})
    await finish(500)
    assert.equal(injectedError.mock.callCount(), 1)
    injectedError.mock.restore()
    assert.deepEqual(snapshot(db), before)
    db.exec("DROP TRIGGER simulate_failure")
    assert.deepEqual(await finish(200), {
      completedRequirementId: r.id,
      completedSourceIds: [a.id, b.id],
    })
    for (const id of [a.id, b.id, r.id])
      assert.equal((await req("GET", "/nodes/" + id)).node.status, "completed")
    await req(
      "POST",
      "/requirements/" + r.id + "/tasks",
      { title: "太晚" },
      409,
    )
    const lone = await make("requirement", "没有活动子项"),
      only = await req(
        "POST",
        "/requirements/" + lone.id + "/tasks",
        { title: "归档" },
        201,
      )
    await req("DELETE", "/nodes/" + only.id)
    assert.equal((await req("GET", "/nodes/" + lone.id)).canComplete, false)
  })
  it("活动任务保留已归档的父需求与提案来源", async (t) => {
    const { req, make } = setup(t)
    const a = await make("proposal", "归档来源"),
      b = await make("idea", "活动来源")
    const r = await req(
      "POST",
      "/evolution/merge",
      { sourceIds: [a.id, b.id], title: "父需求" },
      201,
    )
    const task = await req(
      "POST",
      "/requirements/" + r.id + "/tasks",
      { title: "继续进行" },
      201,
    )
    await req("DELETE", "/nodes/" + a.id)
    await req("DELETE", "/nodes/" + r.id)
    const detail = await req("GET", "/tasks/" + task.id + "/process")
    assert.equal(detail.parent.id, r.id)
    assert.ok(detail.parent.archivedAt)
    assert.equal(detail.parentCanComplete, false)
    assert.deepEqual(
      detail.sources.map((n: { id: string; archivedAt: string | null }) => [
        n.id,
        !!n.archivedAt,
      ]),
      [
        [a.id, true],
        [b.id, false],
      ],
    )
  })
  it("每个创建入口只初始化一条活动主线和初始历史", async (t) => {
    const { req, db, make } = setup(t, true)
    const root = await make("task", "独立"),
      idea = await make("proposal", "提案"),
      r = await make("requirement", "需求")
    await req("POST", "/nodes/" + root.id + "/duplicate", {}, 201)
    await req(
      "POST",
      "/requirements/" + r.id + "/tasks",
      { title: "子任务" },
      201,
    )
    await req(
      "POST",
      "/evolution/quick-task",
      { title: "直通", sourceId: idea.id },
      201,
    )
    assert.deepEqual(
      db
        .prepare(
          "SELECT n.id FROM nodes n LEFT JOIN task_work_streams s ON s.task_node_id=n.id AND s.kind='main' AND s.cancelled_at IS NULL WHERE n.node_kind='task' GROUP BY n.id HAVING count(s.id)!=1",
        )
        .all(),
      [],
    )
    assert.deepEqual(
      db
        .prepare(
          "SELECT s.id FROM task_work_streams s LEFT JOIN stage_history h ON h.stream_id=s.id AND h.action='entered' GROUP BY s.id HAVING count(h.id)!=1",
        )
        .all(),
      [],
    )
  })
})
