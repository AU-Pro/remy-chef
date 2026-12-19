import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { it } from "node:test"
import { cryoNode } from "../apps/server/src/domain/cryo"
import { node } from "../apps/server/src/domain/model"
import { createApp } from "../apps/server/src/routes/app"
import { setup, snapshot } from "./support"

type Entry = { id: string; label: string }
type State = { undo: Entry | null; redo: Entry | null; sequence: number }

function tab(app: ReturnType<typeof setup>["app"], scope = "none", session = randomUUID()) {
  let state: State = { undo: null, redo: null, sequence: 0 }
  async function request(method: string, path: string, data: unknown, status = 200, extra = {}) {
    const response = await app.request("http://127.0.0.1/api" + path, {
      method, headers: {
        host: "127.0.0.1", origin: "http://127.0.0.1", "content-type": "application/json",
        "X-Remy-Session": session, "X-Remy-Scope": encodeURIComponent(scope), ...extra,
      },
      body: JSON.stringify(data),
    })
    const body = await response.json() as any
    assert.equal(response.status, status, method + " " + path + " " + JSON.stringify(body))
    const header = response.headers.get("X-Remy-History")
    if (header) {
      const next = JSON.parse(decodeURIComponent(header))
      assert.ok(next.sequence > state.sequence)
      state = next
    }
    return { body, header }
  }
  async function edit(method: string, path: string, data: unknown, status = 200) {
    const { body, header } = await request(method, path, data, status)
    assert.ok(header, path)
    return body
  }
  async function replay(direction: "undo" | "redo", expected = 200) {
    const item = state[direction]
    assert.ok(item, direction)
    const { body, header } = await request("POST", "/history/" + direction, { id: item.id }, expected)
    if (expected === 200) {
      assert.ok(header)
      assert.deepEqual(body, { label: item.label })
      assert.deepEqual(state[direction === "undo" ? "redo" : "undo"], item)
    } else assert.equal(header, null)
  }
  return {
    request, edit, session, state: () => state,
    undo: (status?: number) => replay("undo", status),
    redo: (status?: number) => replay("redo", status),
  }
}

async function unchangedConflict(
  db: ReturnType<typeof setup>["db"], client: ReturnType<typeof tab>, direction: "undo" | "redo",
) {
  const before = snapshot(db)
  const { undo, redo } = client.state()
  await client[direction](409)
  // A no-op returns both current server-side stack heads without changing either.
  await client.edit("PATCH", "/canvas/layout", { space: "none", frames: [], nodes: [] })
  assert.deepEqual(client.state().undo, undo)
  assert.deepEqual(client.state().redo, redo)
  assert.deepEqual(snapshot(db), before)
}

it("标签页、视图、栈顶和本机来源独立校验，无变化与失败不移栈，分支清掉重做", async (t) => {
  const { app, db, make } = setup(t)
  const a = tab(app)
  const b = tab(app)
  const other = tab(app, "all", a.session)
  const task = await make("task", "卡片")
  const path = "/nodes/" + task.id
  await a.edit("PATCH", path, { importance: 1 })
  const first = a.state().undo!
  await a.edit("PATCH", path, { importance: 2 })
  const current = a.state().undo!
  const before = snapshot(db)
  for (const [client, item] of [[a, first], [b, current], [other, current]] as const)
    await client.request("POST", "/history/undo", { id: item.id }, 409)
  await a.request("POST", "/history/undo", { id: current.id }, 403, { origin: "https://not-local.test" })
  await a.request("POST", "/history/undo", { id: current.id, sql: "bad" }, 422)
  assert.deepEqual(snapshot(db), before)
  await a.undo()
  assert.equal(node(db, task.id).importance, 1)
  await a.edit("PATCH", path, { importance: 1 })
  assert.deepEqual(a.state().redo, current)
  await a.request("PATCH", path, { importance: 4 }, 422)
  await a.undo()
  assert.equal(node(db, task.id).importance, 0)
  await a.redo()
  await a.redo()
  await a.undo()
  await a.edit("PATCH", path, { urgency: 2 })
  assert.equal(a.state().redo, null)
  await a.request("POST", "/history/redo", { id: current.id }, 409)
  await b.edit("PATCH", path, { urgency: 3 })
  await a.undo(409)
  assert.equal(node(db, task.id).urgency, 3)
  await b.undo()
  await a.undo()
  assert.equal(node(db, task.id).urgency, 0)
})

it("整批布局含框尺寸、归属和删框，多次往返版本递增，保留正文和目标版本", async (t) => {
  const { app, db, make } = setup(t)
  const a = tab(app)
  const notes = [await make("note", "甲"), await make("note", "乙")]
  const frame = await a.edit("POST", "/frames", { title: "框", x: 10, y: 20, width: 250, height: 100 }, 201)
  const readFrame = () => db.prepare("SELECT * FROM canvas_frames WHERE id=?").get(frame.id)
  await a.edit("PATCH", "/frames/" + frame.id, { title: "新框", styleVariant: "inverse" })
  for (const revision of [1, 2])
    await a.edit("PATCH", "/canvas/layout", {
      space: "none",
      frames: [{ id: frame.id, x: revision, y: 1, width: revision * 300, height: 400, expectedLayoutRevision: revision }],
      nodes: notes.map(({ id }, index) => ({
        id, x: revision * Math.PI + index, y: 80, frameId: frame.id, expectedLayoutRevision: revision,
      })),
    })
  const path = "/nodes/" + notes[0].id
  assert.equal((await a.request("PATCH", path, { bodyMd: "自动保存", expectedBodyRevision: 1 })).header, null)
  assert.equal((await a.request("PATCH", path, { targetVersion: "v2" })).header, null)
  await a.edit("DELETE", "/frames/" + frame.id, {})
  for (let round = 0; round < 2; round++) {
    await a.undo()
    assert.equal(readFrame()!.width, 600)
    const revision = node(db, notes[0].id).layoutRevision
    assert.equal(node(db, notes[1].id).canvasFrameId, frame.id)
    await a.undo()
    assert.equal(node(db, notes[0].id).x, Math.PI)
    assert.equal(readFrame()!.width, 300)
    await a.undo()
    const n = node(db, notes[0].id)
    assert.deepEqual([n.x, n.canvasFrameId, n.bodyMd, n.targetVersion], [80, null, "自动保存", "v2"])
    assert.equal(n.layoutRevision, revision + 2)
    await a.undo()
    assert.equal(readFrame()!.title, "框")
    await a.undo()
    assert.equal(readFrame(), undefined)
    for (let i = 0; i < 5; i++) await a.redo()
    assert.equal(readFrame(), undefined)
    assert.equal(node(db, notes[1].id).canvasFrameId, null)
  }
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
})

it("合并、派生、归档、引用与拆分保持原 ID、关联、主线和初始历史", async (t) => {
  const { app, db, make, req } = setup(t)
  const a = tab(app)
  const x = await make("idea", "甲"), y = await make("proposal", "乙")
  const reqNode = await a.edit("POST", "/evolution/merge", { sourceIds: [x.id, y.id], title: "需求" }, 201)
  const child = await a.edit("POST", "/requirements/" + reqNode.id + "/tasks", { title: "子任务" }, 201)
  const edge = await a.edit("POST", "/edges", { sourceNodeId: x.id, targetNodeId: child.id }, 201)
  await a.edit("DELETE", "/edges/" + edge.id, {})
  await a.edit("DELETE", "/nodes/" + child.id, {})
  const edges = () => db.prepare("SELECT * FROM node_edges ORDER BY rowid").all()
  const expected = edges()
  for (let round = 0; round < 2; round++) {
    await a.undo()
    assert.equal(node(db, child.id).streamId, child.streamId)
    await a.undo()
    assert.equal(edges().at(-1)?.id, edge.id)
    await a.undo()
    await a.undo()
    assert.equal((await req("GET", "/nodes/" + reqNode.id)).children.length, 0)
    await a.undo()
    assert.equal(node(db, x.id).status, "open")
    assert.deepEqual(edges(), [])
    for (let i = 0; i < 5; i++) await a.redo()
    assert.equal(node(db, y.id).status, "merged")
    assert.deepEqual(edges(), expected)
    assert.equal(db.prepare("SELECT count(*) AS n FROM stage_history").get()!.n, 1)
  }
  for (let i = 0; i < 5; i++) await a.undo()
  const { children } = await a.edit("POST", "/evolution/split", {
    sourceId: x.id, children: [{ title: "一" }, { title: "二" }],
  }, 201)
  await a.undo()
  assert.deepEqual(edges(), [])
  await a.redo()
  assert.deepEqual(edges().map((e) => e.target_node_id), children.map((n: { id: string }) => n.id))
  await req("POST", "/edges", { sourceNodeId: y.id, targetNodeId: children[0].id }, 201)
  const before = snapshot(db)
  await a.undo(409)
  assert.deepEqual(snapshot(db), before)
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
})

it("父需求已归档或完结，不能撤销未验收子任务的归档", async (t) => {
  const { app, db, make, req } = setup(t)
  const a = tab(app), b = tab(app)
  const parent = await make("requirement", "父需求")
  const path = "/requirements/" + parent.id
  const accepted = await req("POST", path + "/tasks", { title: "已验收" }, 201)
  const open = await req("POST", path + "/tasks", { title: "未验收" }, 201)
  while (node(db, accepted.id).stage !== "completed") {
    const { stage, stageRevision } = node(db, accepted.id)
    await req("POST", "/streams/" + accepted.streamId + "/stage", {
      action: stage === "human_accept" ? "accept" : "advance", expectedStageRevision: stageRevision,
    })
  }
  await a.edit("DELETE", "/nodes/" + open.id, {})
  await b.edit("DELETE", "/nodes/" + parent.id, {})
  await unchangedConflict(db, a, "undo")
  await b.undo()
  await req("POST", path + "/complete", {})
  await unchangedConflict(db, a, "undo")
})

it("移框或缩放后有新成员时拒绝回放，成员退出后可重试并保留框标题", async (t) => {
  const { app, db, make, req } = setup(t)
  const a = tab(app), b = tab(app)
  for (const direction of ["undo", "redo"] as const) {
    const initial = { x: 0, y: 0, width: 500, height: 350 }
    const frame = await req("POST", "/frames", { ...initial, title: "初始" }, 201)
    const card = await make("note", "后来加入")
    const bounds = direction === "undo" ? { ...initial, x: 1200 } : { ...initial, height: 480 }
    await a.edit("PATCH", "/canvas/layout", {
      space: "none", nodes: [], frames: [{ ...bounds, id: frame.id, expectedLayoutRevision: 1 }],
    })
    if (direction === "redo") await a.undo()
    await b.edit("PATCH", "/frames/" + frame.id, { title: "已改名" })
    await b.edit("PATCH", "/canvas/layout", {
      space: "none", frames: [],
      nodes: [{ id: card.id, x: bounds.x + 40, y: 60, frameId: frame.id, expectedLayoutRevision: 1 }],
    })
    await unchangedConflict(db, a, direction)
    await b.undo()
    await a[direction]()
    assert.equal(db.prepare("SELECT title FROM canvas_frames WHERE id=?").get(frame.id)!.title, "已改名")
  }
})

it("撤销和重做跨框移动要检查源框与目标框的位置和尺寸，保留独立正文与样式", async (t) => {
  const { app, db, make, req } = setup(t)
  const a = tab(app), b = tab(app)
  const card = await make("note", "跨框")
  const size = { width: 500, height: 350, y: 0 }
  const left = await req("POST", "/frames", { ...size, x: 0, title: "左" }, 201)
  const right = await req("POST", "/frames", { ...size, x: 800, title: "右" }, 201)
  for (const frame of [left, right])
    await a.edit("PATCH", "/canvas/layout", {
      space: "none", frames: [], nodes: [{
        id: card.id, x: frame.x + 40, y: 60, frameId: frame.id, expectedLayoutRevision: node(db, card.id).layoutRevision,
      }],
    })
  await b.edit("PATCH", "/canvas/layout", {
    space: "none", nodes: [], frames: [{ ...size, id: left.id, x: -800, expectedLayoutRevision: 1 }],
  })
  await unchangedConflict(db, a, "undo")
  await b.undo()
  await a.undo()
  await b.edit("PATCH", "/canvas/layout", {
    space: "none", nodes: [], frames: [{ ...size, id: right.id, x: 800, width: 320, expectedLayoutRevision: 1 }],
  })
  await unchangedConflict(db, a, "redo")
  await b.undo()
  await b.edit("PATCH", "/frames/" + right.id, { styleVariant: "ghost" })
  await req("PATCH", "/nodes/" + card.id, { bodyMd: "独立正文", expectedBodyRevision: 1 })
  await a.redo()
  const restored = node(db, card.id)
  assert.deepEqual([restored.canvasFrameId, restored.x, restored.bodyMd], [right.id, 840, "独立正文"])
  assert.equal(db.prepare("SELECT style_variant FROM canvas_frames WHERE id=?").get(right.id)!.style_variant, "ghost")
})

it("冻结与自动变冷的解冻都能恢复冷却时钟，跨项目合成一步", async (t) => {
  const { app, db, make, req } = setup(t)
  const a = tab(app, "all")
  const p = await req("POST", "/projects", { name: "测试" }, 201)
  const x = await make("idea", "甲", p.id), y = await make("proposal", "乙")
  db.exec("UPDATE nodes SET last_progress_at='2001-01-01T00:00:00.000Z'")
  const read = () => [cryoNode(db, x.id), cryoNode(db, y.id)]
  const initial = read()
  await a.edit("POST", "/evolution/freeze", { nodeIds: [x.id] })
  const frozen = read()
  await a.edit("POST", "/evolution/unfreeze", { nodeIds: [x.id, y.id] })
  const thawed = read()
  assert.ok(thawed.every((item) => item.days === 0))
  for (let round = 0; round < 2; round++) {
    await a.undo()
    assert.deepEqual(read(), frozen)
    await a.undo()
    assert.deepEqual(read(), initial)
    await a.redo()
    await a.redo()
    assert.deepEqual(read(), thawed)
  }
})

it("跨步骤拖动取首个绑定阶段，一步撤销和重做双轨，派发后拒绝重做", async (t) => {
  const { app, db, make, req } = setup(t)
  const project = await req("POST", "/projects", { name: "项目板" }, 201)
  await req("PUT", "/projects/" + project.id + "/board-mode", { mode: "custom" })
  const task = await make("task", "直接进入测试", project.id)
  const target = await req("POST", "/board/columns", {
    scope: "project", projectId: project.id, name: "验证", boundStages: ["testing", "coding"],
  }, 201)
  const client = tab(app, project.id)
  const placement = () => {
    const n = node(db, task.id)
    return [n.stage, n.stageRevision, n.boardColumnId, n.globalBoardColumnId]
  }
  await client.edit("POST", "/board/moves", {
    view: { track: "project", filter: project.id }, taskId: task.id,
    fromColumnId: task.boardColumnId, toColumnId: target.id, expectedStageRevision: 1,
  })
  assert.deepEqual(placement(), ["testing", 2, target.id, "global_build"])
  await client.undo()
  assert.deepEqual(placement(), ["clarify", 3, task.boardColumnId, "global_inbox"])
  assert.equal(client.state().undo, null)
  await client.redo()
  assert.deepEqual(placement(), ["testing", 4, target.id, "global_build"])
  const history = db.prepare(`SELECT from_stage,to_stage FROM stage_history
    WHERE stream_id=? ORDER BY stage_revision`).all(task.streamId)
  assert.deepEqual(history.map((row) => [row.from_stage, row.to_stage]), [
    [null, "clarify"], ["clarify", "testing"], ["testing", "clarify"], ["clarify", "testing"],
  ])
  await client.undo()
  db.prepare("INSERT INTO t3_thread_links(id,stream_id,dispatch_code) VALUES('link',?,'queued')").run(task.streamId)
  await unchangedConflict(db, client, "redo")
})

it("双轨移动和连续人工推进可反复往返，阶段只追加历史，失败后同一步可重试", async (t) => {
  const { app, db, make, req } = setup(t)
  const project = await req("POST", "/projects", { name: "测试" }, 201)
  await req("PUT", "/projects/" + project.id + "/board-mode", { mode: "custom" })
  const a = tab(app, project.id)
  const card = await a.edit("POST", "/nodes", { nodeKind: "task", projectId: project.id, title: "甲" }, 201)
  assert.equal(a.state().undo?.label, "新建 Task")
  const hidden = await make("task", "乙")
  const local = await req("GET", "/board?track=project&filter=" + project.id)
  const get = () => node(db, card.id)
  const history = () => db.prepare("SELECT * FROM stage_history WHERE stream_id=? ORDER BY stage_revision").all(card.streamId)
  const inbox = local.columns[0].id, plan = local.columns[1].id
  const start = snapshot(db)
  await a.edit("POST", "/board/moves", {
    view: { track: "project", filter: project.id }, taskId: card.id,
    fromColumnId: inbox, toColumnId: plan, expectedStageRevision: 1,
  })
  const path = "/streams/" + card.streamId + "/stage"
  for (const expectedStageRevision of [2, 3])
    await a.edit("POST", path, { action: "advance", expectedStageRevision })
  assert.equal(get().stage, "coding")
  assert.equal(node(db, hidden.id).globalBoardPosition, 0)
  const before = snapshot(db)
  db.exec("CREATE TRIGGER fail_stage BEFORE INSERT ON stage_history BEGIN SELECT RAISE(ABORT,'failed'); END")
  await a.undo(409)
  assert.deepEqual(snapshot(db), before)
  db.exec("DROP TRIGGER fail_stage")
  for (let round = 0; round < 2; round++) {
    await a.undo()
    assert.equal(get().stage, "review_plan")
    await a.undo()
    assert.equal(get().stage, "plan")
    assert.deepEqual([get().boardColumnId, get().globalBoardColumnId], [plan, "global_plan"])
    await a.undo()
    assert.deepEqual([get().stage, get().boardColumnId, get().globalBoardColumnId], ["clarify", inbox, "global_inbox"])
    assert.equal(node(db, hidden.id).globalBoardPosition, 1)
    assert.equal(history().at(-1)?.from_stage, "plan")
    assert.match(String(history().at(-1)?.summary), /撤销/)
    for (let i = 0; i < 3; i++) await a.redo()
    assert.equal(get().stage, "coding")
    assert.match(String(history().at(-1)?.summary), /重做/)
    assert.equal(get().stageRevision, 10 + round * 6)
  }
  assert.deepEqual(history().slice(0, 1), start.stage_history.filter((row) => row.stream_id === card.streamId))
  assert.ok(history().every((row, index) => row.stage_revision === index + 1))
  db.prepare("INSERT INTO t3_thread_links(id,stream_id,dispatch_code,is_stage_writer) VALUES('mock',?,'mock',1)")
    .run(card.streamId)
  const linked = snapshot(db)
  await a.undo(409)
  assert.deepEqual(snapshot(db), linked)
})

it("同列、跨列、泳道增删改排序与归档卡迁移保持双轨顺序和外键", async (t) => {
  const { app, db, req, make } = setup(t)
  const a = tab(app, "all")
  const p = await req("POST", "/projects", { name: "测试" }, 201)
  const x = await make("task", "甲", p.id)
  await make("task", "隐藏卡")
  const y = await make("task", "乙", p.id)
  const old = await make("task", "归档卡")
  await req("DELETE", "/nodes/" + old.id)
  const read = () => ({
    columns: db.prepare("SELECT id,position,name FROM board_columns ORDER BY position").all(),
    tasks: db.prepare(`SELECT id,archived_at,board_column_id,board_position,global_board_column_id,global_board_position
      FROM nodes ORDER BY id`).all(),
  })
  const initial = read()
  const move = (id: string, to: string, extra = {}) => a.edit("POST", "/board/moves", {
    taskId: id, view: { track: "project", filter: p.id }, expectedStageRevision: 1,
    fromColumnId: "global_inbox", toColumnId: to, ...extra,
  })
  await move(y.id, "global_inbox", { beforeTaskId: x.id })
  const ordered = read()
  assert.equal(node(db, y.id).globalBoardPosition, 0)
  const lane = await a.edit("POST", "/board/columns", { name: "手动", scope: "global" }, 201)
  await a.edit("PATCH", "/board/columns/" + lane.id, { name: "待核对" })
  await a.edit("PUT", "/board/columns/order", {
    scope: "global", columnIds: read().columns.map((col) => col.id).reverse(),
  })
  await move(y.id, lane.id)
  const moved = read()
  await a.edit("DELETE", "/board/columns/global_inbox", { replacementColumnId: lane.id })
  const migrated = read()
  assert.ok(migrated.tasks.every((card) => card.board_column_id === lane.id))
  for (let round = 0; round < 2; round++) {
    await a.undo()
    assert.deepEqual(read(), moved)
    for (let i = 0; i < 4; i++) await a.undo()
    assert.deepEqual(read(), ordered)
    await a.undo()
    assert.deepEqual(read(), initial)
    for (let i = 0; i < 6; i++) await a.redo()
    assert.deepEqual(read(), migrated)
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
  }
})

async function firstClarifyColumn(
  db: ReturnType<typeof setup>["db"], client: ReturnType<typeof tab>, projectId: string | null = null,
) {
  const template = { scope: projectId ? "project" : "global", projectId }
  const old = db.prepare("SELECT id FROM board_columns WHERE project_id IS ? ORDER BY position").all(projectId)
  const lane = await client.edit("POST", "/board/columns", {
    ...template, name: "优先澄清", boundStages: ["clarify"],
  }, 201)
  await client.edit("PUT", "/board/columns/order", {
    ...template, columnIds: [lane.id, ...old.map((column) => column.id)],
  })
  return lane.id
}

for (const mode of ["global", "custom"]) {
  it(`${mode} 模板反复撤销泳道、新建、派生、复制与移动，双轨位置、关联和审计保持一致`, async (t) => {
    const { app, db, make, req } = setup(t)
    const p = await req("POST", "/projects", { name: "双轨" }, 201)
    if (mode === "custom") await req("PUT", "/projects/" + p.id + "/board-mode", { mode })
    const parent = await make("requirement", "来源", p.id)
    const a = tab(app, p.id)
    const columns = () => db.prepare("SELECT id,project_id,position FROM board_columns ORDER BY id").all()
    const initial = columns()
    const global = await firstClarifyColumn(db, a)
    const local = mode === "custom" ? await firstClarifyColumn(db, a, p.id) : global
    const laneSteps = mode === "custom" ? 4 : 2
    const child = await a.edit("POST", "/requirements/" + parent.id + "/tasks", { title: "派生" }, 201)
    const copy = await a.edit("POST", "/nodes/" + child.id + "/duplicate", {}, 201)
    const task = await a.edit("POST", "/nodes", {
      projectId: p.id, nodeKind: "task", title: "新建", bodyMd: "保留内容",
    }, 201)
    const tasks = () => db.prepare(`SELECT n.id,n.title,n.body_md,n.archived_at,s.id AS stream,s.stage,
      n.board_column_id,n.board_position,n.global_board_column_id,n.global_board_position
      FROM nodes n JOIN task_work_streams s ON s.task_node_id=n.id ORDER BY n.id`).all()
    const created = tasks()
    assert.equal(created.length, 3)
    assert.ok(created.every((row) => row.board_column_id === local && row.global_board_column_id === global))
    await a.edit("POST", "/board/moves", {
      view: { track: "global", filter: p.id }, taskId: task.id, expectedStageRevision: 1,
      fromColumnId: global, toColumnId: "global_plan",
    })
    const moved = tasks()
    const saved = snapshot(db)
    for (let round = 0; round < 2; round++) {
      await a.undo()
      assert.deepEqual(tasks(), created)
      for (const card of [task, copy, child]) {
        await a.undo()
        assert.ok(tasks().find((row) => row.id === card.id)?.archived_at)
      }
      const archived = tasks()
      for (let i = 0; i < laneSteps; i++) {
        await a.undo()
        assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
      }
      assert.deepEqual(columns(), initial)
      assert.ok(tasks().every((row) => row.archived_at && row.board_column_id !== local && row.global_board_column_id !== global))
      assert.deepEqual(snapshot(db).node_edges, [])
      for (let i = 0; i < laneSteps; i++) {
        await a.redo()
        assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
      }
      assert.deepEqual(tasks(), archived)
      for (const card of [child, copy, task]) {
        await a.redo()
        assert.equal(node(db, card.id).streamId, card.streamId)
      }
      assert.deepEqual(tasks(), created)
      await a.redo()
      assert.deepEqual(tasks(), moved)
      const current = snapshot(db)
      assert.deepEqual(current.node_edges, saved.node_edges)
      for (const table of ["stage_history", "activity_events"])
        assert.deepEqual(current[table].slice(0, saved[table].length), saved[table])
      assert.equal(current.stage_history.length, saved.stage_history.length + 2 * (round + 1))
    }
  })
}

it("撤销泳道不能迁移另一页真实归档的任务，同一页暂存的任务也不能部分写入", async (t) => {
  const { app, db } = setup(t)
  const a = tab(app), b = tab(app)
  const lane = await firstClarifyColumn(db, a)
  const mine = await a.edit("POST", "/nodes", { nodeKind: "task", title: "撤销创建" }, 201)
  await a.undo()
  const other = await b.edit("POST", "/nodes", { nodeKind: "task", title: "人工归档" }, 201)
  await b.edit("DELETE", "/nodes/" + other.id, {})
  assert.equal(mine.boardColumnId, lane)
  assert.equal(other.boardColumnId, lane)
  await a.undo()
  await unchangedConflict(db, a, "undo")
})

it("暂存期间列归属发生变化，重做泳道不覆盖新位置，恢复原归属后可重试", async (t) => {
  const { app, db, req } = setup(t)
  const p = await req("POST", "/projects", { name: "双轨" }, 201)
  const a = tab(app)
  const lane = await firstClarifyColumn(db, a)
  const task = await a.edit("POST", "/nodes", { projectId: p.id, nodeKind: "task", title: "暂存" }, 201)
  for (let i = 0; i < 3; i++) await a.undo()
  await req("PUT", "/projects/" + p.id + "/board-mode", { mode: "custom" })
  await unchangedConflict(db, a, "redo")
  await req("PUT", "/projects/" + p.id + "/board-mode", { mode: "global" })
  for (let i = 0; i < 3; i++) await a.redo()
  const restored = node(db, task.id)
  assert.deepEqual([restored.boardColumnId, restored.globalBoardColumnId], [lane, lane])
})

it("并发新卡不能占用旧排序位置，新增框成员和执行批次阻止旧操作回放", async (t) => {
  const { app, db, req, make } = setup(t)
  const a = tab(app)
  const x = await make("task", "甲")
  await a.edit("DELETE", "/nodes/" + x.id, {})
  await make("task", "新卡")
  const before = snapshot(db)
  await a.undo(409)
  assert.deepEqual(snapshot(db), before)
  const f = await a.edit("POST", "/frames", { title: "新建", x: 1, y: 1, width: 500, height: 500 }, 201)
  const n = await make("note", "新成员")
  await req("PATCH", "/canvas/layout", {
    space: "none", frames: [], nodes: [{ id: n.id, x: 60, y: 80, frameId: f.id, expectedLayoutRevision: 1 }],
  })
  await a.undo(409)
  assert.equal(node(db, n.id).canvasFrameId, f.id)
  const y = await a.edit("POST", "/nodes", { nodeKind: "task", title: "乙" }, 201)
  await req("POST", "/tasks/" + y.id + "/batches", { title: "新批次" }, 201)
  await a.undo(409)
  assert.equal(node(db, y.id).archivedAt, null)
})

it("同一范围最多 100 步，旧客户端不写栈，验收和退回不能借旧记录跨过", async (t) => {
  const { app, db, make } = setup(t)
  const a = tab(app)
  const x = await make("task", "甲")
  for (let i = 1; i <= 102; i++)
    await a.edit("PATCH", "/nodes/" + x.id, { importance: i % 4 })
  for (let i = 0; i < 100; i++) await a.undo()
  assert.equal(a.state().undo, null)
  assert.equal(node(db, x.id).importance, 2)
  const path = "/streams/" + x.streamId + "/stage"
  for (const action of ["return", "accept"]) {
    while (node(db, x.id).stage !== "human_accept")
      await a.edit("POST", path, { action: "advance", expectedStageRevision: node(db, x.id).stageRevision })
    const result = await a.request("POST", path, {
      action, expectedStageRevision: node(db, x.id).stageRevision, reason: "人工确认",
    })
    assert.equal(result.header, null)
    const before = snapshot(db)
    await a.undo(409)
    assert.deepEqual(snapshot(db), before)
  }
})

it("服务重启后同一标签能接收并撤销新的布局操作，旧栈失效", async (t) => {
  const { app, db, make } = setup(t)
  const n = await make("note", "重启测试")
  const page = tab(app)
  const move = (client: ReturnType<typeof tab>, revision: number) =>
    client.edit("PATCH", "/canvas/layout", {
      space: "none", frames: [],
      nodes: [{ id: n.id, x: revision, y: 10, frameId: null, expectedLayoutRevision: revision }],
    })
  for (const revision of [1, 2, 3]) await move(page, revision)
  const previous = page.state()
  const restarted = tab(createApp(db), "none", page.session)
  await restarted.request("POST", "/history/undo", { id: previous.undo!.id }, 409)
  await move(restarted, 4)
  assert.ok(Number.isSafeInteger(restarted.state().sequence))
  assert.ok(restarted.state().sequence > previous.sequence)
  await restarted.undo()
  assert.equal(node(db, n.id).x, 3)
  assert.equal(restarted.state().undo, null)
})

it("布局中未移动的对象不产生空步骤，也不会使前一步失效", async (t) => {
  const { app, db, make } = setup(t)
  const page = tab(app)
  const x = await make("note", "甲")
  const y = await make("note", "乙")
  const save = (left: number, right: number) =>
    page.edit("PATCH", "/canvas/layout", {
      space: "none", frames: [],
      nodes: [x, y].map(({ id }, index) => ({
        id, x: index ? right : left, y: 100, frameId: null, expectedLayoutRevision: node(db, id).layoutRevision,
      })),
    })
  await save(90, 80)
  const first = page.state().undo
  await save(90, 80)
  assert.deepEqual(page.state().undo, first)
  await save(90, 100)
  await page.undo()
  await page.undo()
  assert.deepEqual([node(db, x.id).x, node(db, y.id).x], [80, 80])
  await page.redo()
  await page.redo()
  assert.deepEqual([node(db, x.id).x, node(db, y.id).x], [90, 100])
})

it("全览中的项目行移动归入 all 历史，同状态重试后旧撤销记录失效", async (t) => {
  const { app, db, req, make } = setup(t)
  const project = await req("POST", "/projects", { name: "矩阵" }, 201)
  const task = await make("task", "主线", project.id)
  db.prepare(`INSERT INTO t3_thread_links(id,stream_id,dispatch_code,is_stage_writer,sync_state)
    VALUES('original',?,'code',1,'error')`).run(task.streamId)
  const all = tab(app, "all")
  const local = tab(app, project.id, all.session)
  await all.edit("POST", "/board/moves", {
    view: { track: "global", filter: project.id }, taskId: task.id,
    fromColumnId: task.globalBoardColumnId, toColumnId: "global_plan", expectedStageRevision: 1,
  })
  await local.request("POST", "/history/undo", { id: all.state().undo!.id }, 409)
  await all.undo()
  assert.equal(node(db, task.id).stage, "clarify")
  await all.redo()
  assert.equal(node(db, task.id).stage, "plan")
  db.prepare(`INSERT INTO activity_events(id,node_id,stream_id,thread_link_id,actor_kind,actor_id,source,type,payload_json)
    VALUES('retry',?,?,'original','human','local','http','t3.retry','{}')`).run(task.id, task.streamId)
  await unchangedConflict(db, all, "undo")
})
