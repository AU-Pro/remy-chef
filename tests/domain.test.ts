import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { Process, stages } from "../packages/shared/src"
import { context, event, recordEdge } from "../apps/server/src/domain/model"
import { setup, snapshot } from "./support"

describe("3 · 领域演化、冻结与统一阶段转换", () => {
  it("Task 改色、恢复默认、复制与正文版本原子校验", async (t) => {
    const { req, make, db } = setup(t)
    const task = await req("POST", "/nodes", {
      nodeKind: "task", title: "配色", cardColor: "primary", cardWash: "fade", importance: 6, urgency: 5,
    }, 201)
    const path = "/nodes/" + task.id
    const note = await make("note", "笔记")
    assert.deepEqual([note.cardColor, note.cardWash, note.importance, note.urgency], [null, null, 0, 0])
    assert.deepEqual([task.cardColor, task.cardWash, task.importance, task.urgency], ["primary", "fade", 6, 5])
    const rated = await req("PATCH", path, { urgency: 6 })
    assert.deepEqual([rated.cardColor, rated.cardWash, rated.importance, rated.urgency], ["primary", "fade", 6, 6])
    db.prepare("UPDATE nodes SET updated_at='2000-01-01',last_progress_at='2000-01-01' WHERE id=?").run(task.id)
    const events = () => db.prepare("SELECT COUNT(*) n FROM activity_events WHERE type='node.edited'").get()!.n
    const before = events()
    const color = await req("PATCH", path, { cardColor: "plum" })
    const wash = await req("PATCH", path, { cardWash: "deeper" })
    const both = await req("PATCH", path, { cardColor: "#123abc", cardWash: "fade" })
    assert.deepEqual([color.cardColor, color.cardWash], ["plum", "fade"])
    assert.deepEqual([wash.cardColor, wash.cardWash], ["plum", "deeper"])
    assert.deepEqual([both.cardColor, both.cardWash], ["#123abc", "fade"])
    for (const change of [color, wash, both]) {
      for (const key of ["bodyRevision", "layoutRevision", "stageRevision"]) assert.equal(change[key], task[key])
      assert.equal(change.lastProgressAt, "2000-01-01")
      assert.notEqual(change.updatedAt, "2000-01-01")
    }
    assert.equal(events(), before)
    const copy = await req("POST", path + "/duplicate", undefined, 201)
    assert.deepEqual([copy.cardColor, copy.cardWash, copy.importance, copy.urgency], ["#123abc", "fade", 6, 6])
    for (const patch of [{}, { title: "不可部分提交" }]) {
      const snap = (await req("GET", path)).node
      const ev = events()
      await req("PATCH", path, { ...patch, expectedBodyRevision: 42, cardColor: null, cardWash: null }, 409)
      assert.deepEqual((await req("GET", path)).node, snap)
      assert.equal(events(), ev)
    }
    const cleared = await req("PATCH", path, { cardWash: null })
    assert.deepEqual([cleared.cardColor, cleared.cardWash], ["#123abc", null])
    await req("PATCH", path, { cardWash: "deeper" })
    const inherited = await req("PATCH", path, { cardColor: null })
    assert.deepEqual([inherited.cardColor, inherited.cardWash], [null, "deeper"])
    assert.equal(events(), before)
  })
  it("创建与 PATCH 均拒绝越界、小数、非法色值和非法深浅，错误请求不写入", async (t) => {
    const { req, make, db } = setup(t)
    const note = await make("note", "校验")
    const before = snapshot(db)
    for (const patch of [
      ...[-1, 7, 1.5].flatMap((v) => [{ importance: v }, { urgency: v }]),
      { cardColor: "#abcdef0" }, { cardColor: "black" }, { cardColor: "__proto__" },
      { cardColor: "var(--primary)" }, { cardColor: "blue", cardWash: "dark" }, { icon: "unsafe" },
    ]) {
      const created = await req("POST", "/nodes", { nodeKind: "note", title: "非法", ...patch }, 422)
      const updated = await req("PATCH", "/nodes/" + note.id, patch, 422)
      for (const result of [created, updated]) assert.equal(result.error.code, "invalid_input")
    }
    assert.deepEqual(snapshot(db), before)
  })
  it("领域操作保留调用方传入的身份和来源", (t) => {
    const { db } = setup(t)
    const actor = {
      actorKind: "agent",
      actorId: "reviewer",
      source: "t3",
    } as const
    const id = event(context(db, actor), "node.edited", null)
    const row = db
      .prepare(
        "SELECT actor_kind,actor_id,source FROM activity_events WHERE id=?",
      )
      .get(id)!
    assert.deepEqual(
      [row.actor_kind, row.actor_id, row.source],
      ["agent", "reviewer", "t3"],
    )
  })
  it("合并选择顺序、语义环、跨空间、拆分直通、批量冻结和受限 PATCH", async (t) => {
    const { db, c, make, req } = setup(t)
    const a = await make("idea", "原话"),
      b = await make("proposal", "引文"),
      p = await req("POST", "/projects", { name: "另一个项目" }, 201),
      foreign = await make("proposal", "异地", p.id)
    await req(
      "POST",
      "/evolution/merge",
      { sourceIds: [a.id, foreign.id], title: "跨空间" },
      409,
    )
    await req(
      "POST",
      "/evolution/merge",
      { sourceIds: [a.id, a.id], title: "重复" },
      422,
    )
    await req("POST", "/evolution/freeze", { nodeIds: [a.id] })
    await req(
      "POST",
      "/evolution/merge",
      { sourceIds: [b.id, a.id], title: "冻结" },
      409,
    )
    const s = snapshot(db)
    await req("POST", "/evolution/freeze", { nodeIds: [b.id, a.id] }, 409)
    assert.deepEqual(snapshot(db), s)
    await req(
      "POST",
      "/evolution/split",
      { sourceId: a.id, children: [{ title: "甲" }, { title: "乙" }] },
      409,
    )
    await req(
      "POST",
      "/evolution/quick-task",
      { sourceId: a.id, title: "冻结直通" },
      409,
    )
    await req("POST", "/evolution/unfreeze", { nodeIds: [a.id] })
    const { children } = await req(
      "POST",
      "/evolution/split",
      { sourceId: a.id, children: [{ title: "甲" }, { title: "乙" }] },
      201,
    )
    assert.throws(() => recordEdge(c, children[0].id, a.id, "split"), /循环/)
    const visual = await req(
      "POST",
      "/edges",
      { sourceNodeId: children[0].id, targetNodeId: a.id },
      201,
    )
    await req("DELETE", "/edges/" + visual.id)
    const task = await req(
      "POST",
      "/evolution/quick-task",
      { sourceId: children[0].id, title: "结论" },
      201,
    )
    assert.equal(task.stage, "clarify")
    const reqNode = await req(
      "POST",
      "/evolution/merge",
      { sourceIds: [b.id, a.id], title: "需求" },
      201,
    )
    assert.equal(reqNode.bodyMd, "## 引文\n\n\n\n## 原话\n\n")
    assert.deepEqual(
      (await req("GET", "/nodes/" + reqNode.id)).sources.map((n: any) => n.id),
      [b.id, a.id],
    )
    await req("POST", "/evolution/freeze", { nodeIds: [a.id] }, 409)
    const edge = db
      .prepare("SELECT id FROM node_edges WHERE relation='merge'")
      .get()!
    await req("DELETE", "/edges/" + edge.id, {}, 409)
    for (const field of [
      "nodeKind",
      "projectId",
      "status",
      "archivedAt",
      "boardColumnId",
      "globalBoardColumnId",
      "canvasFrameId",
      "actorKind",
    ])
      await req("PATCH", "/nodes/" + a.id, { [field]: "x" }, 422)
    await req("PATCH", "/nodes/" + a.id, { title: "没有版本" }, 422)
  })
  for (const entry of ["按钮", "拖卡"])
    it(entry + "支持逐阶段转换、人工确认、退回、并发与完成终态", async (t) => {
      const { db, req, make } = setup(t)
      const task = await make("task", "验收流程")
      const cols: Record<string, string> = {}
      for (const stage of stages)
        cols[stage] = (
          await req(
            "POST",
            "/board/columns",
            { scope: "global", name: stage, boundStages: [stage] },
            201,
          )
        ).id
      let n = task
      const command = async (
        action: string,
        toStage: string,
        expected: number = n.stageRevision,
        reason?: string,
        status = 200,
      ) => {
        const v =
          entry === "按钮"
            ? await req(
                "POST",
                "/streams/" + n.streamId + "/stage",
                { action, toStage, reason, expectedStageRevision: expected },
                status,
              )
            : await req(
                "POST",
                "/board/moves",
                {
                  view: { track: "global", filter: "all" },
                  taskId: n.id,
                  fromColumnId: n.globalBoardColumnId,
                  toColumnId: cols[toStage],
                  expectedStageRevision: expected,
                  action: action === "advance" ? undefined : action,
                  reason,
                },
                status,
              )
        if (status === 200) n = v
        return v
      }
      if (entry === "按钮") await command("advance", "coding", 1, undefined, 409)
      await command("accept", "completed", 1, undefined, 409)
      for (const stage of stages.slice(1, 7)) {
        const rev = n.stageRevision
        await command("advance", stage)
        assert.equal(n.stage, stage)
        assert.equal(n.stageRevision, rev + 1)
        assert.equal(n.status, "open")
        assert.equal(n.boardColumnId, n.globalBoardColumnId)
        const hist = db
          .prepare(
            "SELECT * FROM stage_history WHERE stream_id=? AND stage_revision=?",
          )
          .get(n.streamId, n.stageRevision)!
        assert.equal(hist.to_stage, stage)
        assert.equal(hist.action, "passed")
        assert.ok(
          db
            .prepare("SELECT 1 FROM activity_events WHERE id=?")
            .get(hist.activity_event_id),
        )
        const before = snapshot(db)
        assert.equal(
          (await command("advance", stage, rev, undefined, 409)).error.code,
          "revision_conflict",
        )
        assert.deepEqual(snapshot(db), before)
      }
      await command("advance", "completed", n.stageRevision, undefined, 409)
      await command("return", "plan", n.stageRevision, "  ", 409)
      const reason = '补上 O\'Brien 的例子，再核对 "来源"。'
      await command("return", "plan", n.stageRevision, reason)
      assert.equal(n.roundNo, 2)
      const detail = await req("GET", "/tasks/" + n.id + "/process")
      assert.equal(Process.parse(detail).mainStream.stage, "plan")
      assert.equal(detail.history.at(-1).summary, reason)
      assert.equal(detail.history.at(-1).action, "returned")
      for (const stage of stages.slice(2, 7)) await command("advance", stage)
      await command("accept", "completed")
      assert.equal(n.status, "completed")
      assert.ok(n.completedAt)
      await command("return", "plan", n.stageRevision, "重开", 409)
      await req("POST", "/evolution/freeze", { nodeIds: [n.id] }, 409)
      assert.equal(
        (await req("GET", "/tasks/" + n.id + "/process")).history.length,
        n.stageRevision,
      )
    })
})
