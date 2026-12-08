import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { setup, snapshot } from "./support"
describe("6 · 双轨投影、筛选排序、模板往返与删列", () => {
  it("详情、画布、主板、迷你板和 Task 流程共享卡片颜色", async (t) => {
    const { req, make } = setup(t)
    const parent = await make("requirement", "小组")
    const child = await req("POST", "/requirements/" + parent.id + "/tasks", { title: "任务" }, 201)
    await req("PATCH", "/nodes/" + child.id, { cardColor: "warning" })
    const board = "/board?track=global&filter=all"
    for (const n of [
      (await req("GET", "/nodes/" + child.id)).node,
      (await req("GET", "/canvas?space=none")).nodes.find((n: any) => n.id === child.id),
      (await req("GET", board)).tasks[0],
      (await req("GET", board + "&requirementId=" + parent.id)).tasks[0],
      (await req("GET", "/tasks/" + child.id + "/process")).node,
    ]) assert.equal(n.cardColor, "warning")
  })
  it("隐藏卡相对顺序、无项目及项目投影、归档压紧双轨", async (t) => {
    const { db, make, req } = setup(t),
      p = await req("POST", "/projects", { name: "本机" }, 201)
    const origin = "global_inbox",
      manual = (
        await req(
          "POST",
          "/board/columns",
          { name: "手动", scope: "global" },
          201,
        )
      ).id
    const view = { track: "global", filter: "all" }
    const move = (
      n: any,
      from: string,
      to: string,
      v: any = view,
      anchors = {},
      status = 200,
    ) =>
      req(
        "POST",
        "/board/moves",
        {
          view: v,
          taskId: n.id,
          fromColumnId: from,
          toColumnId: to,
          expectedStageRevision: 1,
          ...anchors,
        },
        status,
      )
    const a = await make("task", "甲", p.id),
      h = await make("task", "隐藏"),
      b = await make("task", "乙", p.id),
      h2 = await make("task", "隐藏乙"),
      c = await make("task", "丙", p.id)
    const v = { track: "project", filter: p.id }
    await move(c, origin, origin, v, { beforeTaskId: b.id, afterTaskId: a.id })
    const order = async (track: string, filter: string) =>
      (
        await req("GET", "/board?track=" + track + "&filter=" + filter)
      ).tasks.map((n: any) => n.id)
    assert.deepEqual(await order("global", "all"), [
      a.id,
      h.id,
      c.id,
      b.id,
      h2.id,
    ])
    assert.deepEqual(await order("project", p.id), [a.id, c.id, b.id])
    await move(b, origin, origin, v, { beforeTaskId: h.id }, 409)
    for (const [n, v] of [
      [h, { track: "global", filter: "none" }],
      [a, { track: "project", filter: p.id }],
    ] as const) {
      const moved = await move(n, origin, manual, v)
      assert.equal(moved.boardColumnId, manual)
      assert.equal(moved.globalBoardColumnId, manual)
    }
    for (const filter of ["all", "none"]) {
      await req("GET", "/board?track=project&filter=" + filter, undefined, 422)
      await move(c, origin, manual, { track: "project", filter }, {}, 422)
    }
    await req(
      "POST",
      "/board/columns",
      { scope: "project", projectId: p.id, name: "非法" },
      409,
    )
    await req("DELETE", "/nodes/" + a.id)
    const ns = db
      .prepare(
        "SELECT * FROM nodes WHERE archived_at IS NULL ORDER BY global_board_position",
      )
      .all()
    for (const n of ns) {
      const global = ns.filter(
        (m) => m.global_board_column_id === n.global_board_column_id,
      )
      assert.equal(global.indexOf(n), n.global_board_position)
      assert.equal(
        global.filter((m) => m.project_id === n.project_id).indexOf(n),
        n.board_position,
      )
    }
  })
  it("筛选列首尾只接受当前边界，隐藏卡不使边界失效", async (t) => {
    const { make, req, db } = setup(t)
    const p = await req("POST", "/projects", { name: "筛选" }, 201)
    const moving = await make("task", "移动", p.id)
    const first = await make("task", "原末卡", p.id)
    const last = await make("task", "新末卡", p.id)
    await make("task", "隐藏卡")
    const move = (anchors: object, status: number) =>
      req(
        "POST",
        "/board/moves",
        {
          view: { track: "global", filter: p.id },
          fromColumnId: "global_inbox",
          toColumnId: "global_inbox",
          taskId: moving.id,
          expectedStageRevision: 1,
          ...anchors,
        },
        status,
      )
    const before = snapshot(db)
    await move({ afterTaskId: first.id }, 409)
    await move({ beforeTaskId: last.id }, 409)
    assert.deepEqual(snapshot(db), before)
    await move({ afterTaskId: last.id }, 200)
    await move({ beforeTaskId: first.id }, 200)
  })
  it("独立项目轨、归档映射、列删除承接、最后一列及外键", async (t) => {
    const { req, make, db } = setup(t),
      p = await req("POST", "/projects", { name: "自定义" }, 201)
    const task = await make("task", "项目卡", p.id),
      old = await make("task", "归档卡", p.id)
    await req("DELETE", "/nodes/" + old.id)
    const mode = (mode: string) =>
      req("PUT", "/projects/" + p.id + "/board-mode", { mode })
    const local = () => req("GET", "/board?track=project&filter=" + p.id)
    const create = (name: string, project: boolean) =>
      req(
        "POST",
        "/board/columns",
        project
          ? { name, scope: "project", projectId: p.id }
          : { name, scope: "global" },
        201,
      )
    await mode("custom")
    const template = await local(),
      start = template.columns[0].id
    assert.notEqual(start, "global_inbox")
    assert.equal(
      db.prepare("SELECT board_column_id FROM nodes WHERE id=?").get(old.id)!
        .board_column_id,
      start,
    )
    const manual = await create("项目手动列", true),
      global = await create("全局手动列", false)
    await req("POST", "/board/moves", {
      view: { track: "project", filter: p.id },
      fromColumnId: start,
      toColumnId: manual.id,
      taskId: task.id,
      expectedStageRevision: 1,
    })
    await req("POST", "/board/moves", {
      view: { track: "global", filter: p.id },
      fromColumnId: "global_inbox",
      toColumnId: global.id,
      taskId: task.id,
      expectedStageRevision: 1,
    })
    assert.equal((await local()).tasks[0].boardColumnId, manual.id)
    await req("DELETE", "/board/columns/" + global.id, {}, 409)
    await req(
      "DELETE",
      "/board/columns/" + global.id,
      { replacementColumnId: manual.id },
      409,
    )
    await req("DELETE", "/board/columns/" + global.id, {
      replacementColumnId: "global_plan",
    })
    let card = (await local()).tasks[0]
    assert.equal(card.globalBoardColumnId, "global_plan")
    assert.equal(card.boardColumnId, manual.id)
    const ordered = (await local()).columns.map((c: any) => c.id).reverse()
    await req(
      "PUT",
      "/board/columns/order",
      { scope: "project", projectId: p.id, columnIds: ordered.slice(1) },
      409,
    )
    await req("PUT", "/board/columns/order", {
      scope: "project",
      projectId: p.id,
      columnIds: ordered,
    })
    assert.deepEqual(
      (await local()).columns.map((c: any) => c.id),
      ordered,
    )
    await req("DELETE", "/board/columns/" + start)
    assert.notEqual(
      db.prepare("SELECT board_column_id FROM nodes WHERE id=?").get(old.id)!
        .board_column_id,
      start,
    )
    await mode("global")
    card = (await local()).tasks[0]
    assert.equal(card.boardColumnId, card.globalBoardColumnId)
    assert.equal(
      db
        .prepare("SELECT COUNT(*) n FROM stage_history WHERE stream_id=?")
        .get(task.streamId)!.n,
      1,
    )
    const globalColumns = (await local()).columns
    for (const col of globalColumns.slice(1))
      await req("DELETE", "/board/columns/" + col.id, {
        replacementColumnId: globalColumns[0].id,
      })
    await req("DELETE", "/board/columns/" + globalColumns[0].id, {}, 409)
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
  })
})
