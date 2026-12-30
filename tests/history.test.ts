import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { it } from "node:test"
import { cryoNode } from "../apps/server/src/domain/cryo"
import { node } from "../apps/server/src/domain/model"
import { createApp } from "../apps/server/src/routes/app"
import { fileSetup, png, setup, snapshot } from "./support"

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

it("图片创建、混合布局、合并选图和移除可连续撤销重做，图片版本只增不减", async (t) => {
  const { db, app, req, upload, make } = fileSetup(t)
  const page = tab(app)
  const { url } = await (await upload(png)).json()
  const x = await make("idea", "甲"), y = await make("proposal", "乙")
  const image = await page.edit("POST", "/canvas/images", { projectId: null, url, x: 1, y: 2 }, 201)
  const other = await req("POST", "/canvas/images", { projectId: null, url, x: 20, y: 20 }, 201)
  const destination = { x: 40, y: 60, expectedLayoutRevision: 1 }
  await page.edit("PATCH", "/canvas/layout", {
    space: "none", frames: [], nodes: [{ ...destination, id: x.id, frameId: null }],
    images: [{ ...destination, id: image.id }],
  })
  const merged = await page.edit("POST", "/evolution/merge", {
    title: "合并", sourceIds: [y.id, x.id], imageIds: [other.id, image.id],
  }, 201)
  const remove = { space: "none", edgeIds: [], nodeIds: [], imageIds: [image.id] }
  await page.edit("POST", "/canvas/delete", remove)
  const selected = () => node(db, merged.id).images!
  const canvas = () => req("GET", "/canvas?space=none")
  let revision = 3
  for (let i = 0; i < 2; i++) {
    assert.ok(selected()[1].archivedAt)
    assert.deepEqual((await canvas()).images, [other])
    await page.undo()
    assert.deepEqual(selected(), [other, { ...image, x: 40, y: 60, layoutRevision: ++revision }])
    await page.undo()
    assert.equal(node(db, x.id).status, "open")
    assert.deepEqual(db.prepare("SELECT * FROM node_images").all(), [])
    await page.undo()
    assert.equal(node(db, x.id).x, x.x)
    assert.equal(db.prepare("SELECT layout_revision FROM canvas_images WHERE id=?").get(image.id)!.layout_revision, ++revision)
    await page.undo()
    assert.deepEqual((await canvas()).images, [other])
    await page.redo()
    await page.redo()
    revision += 2
    await page.redo()
    assert.deepEqual(selected(), [other, { ...image, x: 40, y: 60, layoutRevision: revision }])
    await page.redo()
    assert.equal(selected()[1].layoutRevision, ++revision)
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
  }
})

it("新引用阻止撤销图片创建，移除图片阻止重做带图建卡，自动保存图序不写历史", async (t) => {
  const { db, app, req, upload } = fileSetup(t)
  const page = tab(app), second = tab(app)
  const { url } = await (await upload(png)).json()
  const image = await page.edit("POST", "/canvas/images", { projectId: null, url, x: 1, y: 2 }, 201)
  const card = await second.edit("POST", "/nodes", {
    nodeKind: "requirement", title: "引用", imageIds: [image.id],
  }, 201)
  await unchangedConflict(db, page, "undo")
  await second.undo()
  assert.deepEqual(db.prepare("SELECT * FROM node_images").all(), [])
  await page.edit("POST", "/canvas/delete", { space: "none", nodeIds: [], edgeIds: [], imageIds: [image.id] })
  await unchangedConflict(db, second, "redo")
  await page.undo()
  await second.redo()
  assert.equal(node(db, card.id).images![0].id, image.id)
  const result = await second.request("PATCH", "/nodes/" + card.id, { imageIds: [], expectedBodyRevision: 1 })
  assert.equal(result.header, null)
  await unchangedConflict(db, second, "undo")
  await page.undo()
  assert.deepEqual((await req("GET", "/canvas?space=none")).images, [])
})

it("挡板增删和删列回放恢复原 ID，位置冲突与后来添加的隐藏挡板阻止覆盖", async (t) => {
  const { db, app, req, make } = setup(t)
  const page = tab(app, "global"), second = tab(app, "global")
  const task = await make("task", "锚点")
  await make("task", "下一项")
  const input = { projectId: null, columnId: task.boardColumnId, afterTaskId: task.id }
  const divider = await page.edit("POST", "/board/dividers", input, 201)
  const read = async () => (await req("GET", "/board?track=global&filter=all")).dividers
  await page.undo()
  assert.deepEqual(await read(), [])
  await page.redo()
  assert.deepEqual(await read(), [divider])
  await page.edit("DELETE", "/board/dividers/" + divider.id, {})
  await second.edit("POST", "/board/dividers", input, 201)
  await unchangedConflict(db, page, "undo")
  await second.undo()
  await page.undo()
  await page.redo()
  assert.deepEqual(await read(), [])
  await page.undo()
  await page.edit("DELETE", "/board/columns/" + task.boardColumnId, { replacementColumnId: "global_plan" })
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await read(), [])
    await page.undo()
    assert.deepEqual(await read(), [divider])
    assert.equal(node(db, task.id).boardColumnId, task.boardColumnId)
    await page.redo()
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
  }
  const other = await req("POST", "/board/columns", { name: "外部", scope: "global" }, 201)
  const lane = await page.edit("POST", "/board/columns", { name: "临时", scope: "global" }, 201)
  const move = { taskId: task.id, view: { track: "global", filter: "all" }, expectedStageRevision: 1 }
  await req("POST", "/board/moves", { ...move, fromColumnId: "global_plan", toColumnId: lane.id })
  await second.edit("POST", "/board/dividers", { ...input, columnId: lane.id }, 201)
  await req("POST", "/board/moves", { ...move, fromColumnId: lane.id, toColumnId: other.id })
  await unchangedConflict(db, page, "undo")
  await second.undo()
  await page.undo()
})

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
  await a.request("PATCH", path, { importance: 7 }, 422)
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

it("撤销创建不进入归档，重做属性归档和画布删除保持原时间和事件顺序", async (t) => {
  const { app, db, make, req } = setup(t)
  const client = tab(app)
  const first = await make("task", "第一张")
  const second = await client.edit("POST", "/nodes", { nodeKind: "task", title: "第二张" }, 201)
  const read = () => req("GET", "/board?track=global&filter=all")
  const metadata = () => db.prepare(`SELECT id,archived_at,archive_source,archive_order
    FROM nodes ORDER BY id`).all()
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() })
  await client.edit("DELETE", "/nodes/" + first.id, undefined)
  await client.edit("POST", "/canvas/delete", { space: "none", nodeIds: [second.id], edgeIds: [] })
  const original = metadata()
  const archives = (await read()).archivedTasks
  assert.deepEqual(archives.map((n: { id: string }) => n.id), [second.id, first.id])
  assert.equal(archives[0].archivedAt, archives[1].archivedAt)
  for (const row of original) {
    assert.equal(row.archive_source, "archive")
    const event = db.prepare("SELECT rowid FROM activity_events WHERE node_id=? AND type='node.archived'").get(row.id)!
    assert.equal(row.archive_order, event.rowid)
  }
  for (let round = 0; round < 2; round++) {
    t.mock.timers.tick(1000)
    await client.undo()
    assert.deepEqual((await read()).archivedTasks, [archives[1]])
    await client.undo()
    assert.ok(metadata().every((row) => row.archive_source === null && row.archive_order === null && row.archived_at === null))
    await client.undo()
    const undone = await read()
    assert.deepEqual(undone.archivedTasks, [])
    assert.deepEqual(undone.tasks.map((n: { id: string }) => n.id), [first.id])
    assert.ok(undone.columns.every((column: { archivedCount: number }) => column.archivedCount === 0))
    assert.equal(metadata().find((row) => row.id === second.id)!.archive_source, "undo_create")
    await client.redo()
    assert.equal(node(db, second.id).archivedAt, null)
    await client.redo()
    await client.redo()
    assert.deepEqual(metadata(), original)
    assert.deepEqual((await read()).archivedTasks, archives)
  }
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

it("画布批量删除先核对空间与关系，任一无效时保留全部卡片和连线", async (t) => {
  const { db, app, make, req } = setup(t)
  const client = tab(app)
  const project = await req("POST", "/projects", { name: "别处" }, 201)
  const other = await make("idea", "别处的议题", project.id)
  const note = await make("note", "别处的便签", project.id)
  const foreign = await req("POST", "/edges", { sourceNodeId: other.id, targetNodeId: note.id }, 201)
  const parent = await make("requirement", "需求")
  const child = await req("POST", "/requirements/" + parent.id + "/tasks", { title: "任务" }, 201)
  const derived = db.prepare("SELECT id FROM node_edges WHERE relation='derive'").get()!
  const ref = await req("POST", "/edges", { sourceNodeId: parent.id, targetNodeId: child.id }, 201)
  const bounds = { title: "框", x: 0, y: 0, width: 500, height: 400 }
  const frame = await req("POST", "/frames", bounds, 201)
  const outside = await req("POST", "/frames", { ...bounds, projectId: project.id }, 201)
  const body = { space: "none", nodeIds: [child.id], edgeIds: [ref.id, derived.id], frameIds: [frame.id] }
  const before = snapshot(db)
  for (const invalid of [
    { nodeIds: [child.id, other.id] }, { space: project.id }, { edgeIds: [ref.id, foreign.id] },
    { edgeIds: ["missing"] }, { frameIds: ["missing"] }, { frameIds: [frame.id, outside.id] },
  ]) await client.request("POST", "/canvas/delete", { ...body, ...invalid }, 409)
  for (const invalid of [
    { nodeIds: [], edgeIds: [], frameIds: [] }, { nodeIds: [parent.id, parent.id] }, { edgeIds: [ref.id, ref.id] },
    { frameIds: [frame.id, frame.id] },
  ]) await client.request("POST", "/canvas/delete", { ...body, ...invalid }, 422)
  assert.equal(client.state().undo, null)
  assert.deepEqual(snapshot(db), before)
  await req("DELETE", "/nodes/" + parent.id)
  const archived = snapshot(db)
  await client.request("POST", "/canvas/delete", body, 409)
  assert.deepEqual(snapshot(db), archived)
})

it("归档多张卡与移除独立引用共用一步，保留端点引用、真实演进、框和任务位置", async (t) => {
  const { app, db, make, req } = setup(t)
  const client = tab(app)
  const frame = await req("POST", "/frames", { title: "分组", x: 0, y: 0, width: 700, height: 300 }, 201)
  const parent = await make("requirement", "保留需求")
  const child = await req("POST", "/requirements/" + parent.id + "/tasks", { title: "归档任务" }, 201)
  const second = await make("task", "归档第二张")
  const keep = await make("task", "保留任务")
  await req("PATCH", "/canvas/layout", {
    space: "none", frames: [], nodes: [{ id: second.id, x: 120, y: 80, expectedLayoutRevision: 1, frameId: frame.id }],
  })
  const between = await req("POST", "/edges", { sourceNodeId: second.id, targetNodeId: child.id }, 201)
  const touching = await req("POST", "/edges", { sourceNodeId: keep.id, targetNodeId: second.id }, 201)
  const independent = await req("POST", "/edges", { sourceNodeId: keep.id, targetNodeId: parent.id }, 201)
  const edges = () => db.prepare("SELECT * FROM node_edges ORDER BY id").all()
  const all = edges()
  const kept = all.filter((e) => e.id !== independent.id)
  const ids = [child.id, second.id]
  const result = await client.edit("POST", "/canvas/delete", {
    space: "none", nodeIds: ids, edgeIds: [between.id, touching.id, independent.id],
  })
  assert.deepEqual(result, { nodeIds: ids, edgeIds: [independent.id], frameIds: [] })
  const checkArchived = () => {
    assert.deepEqual(edges(), kept)
    assert.equal(node(db, keep.id).boardPosition, 0)
    assert.equal(node(db, keep.id).globalBoardPosition, 0)
    assert.equal(db.prepare("SELECT count(*) n FROM nodes WHERE archived_at IS NOT NULL").get()!.n, 2)
  }
  checkArchived()
  await client.undo()
  assert.equal(client.state().undo, null)
  assert.deepEqual(edges(), all)
  assert.equal(node(db, child.id).streamId, child.streamId)
  assert.equal(node(db, second.id).canvasFrameId, frame.id)
  assert.equal(node(db, keep.id).globalBoardPosition, 2)
  await client.redo()
  checkArchived()
  await req("DELETE", "/nodes/" + parent.id)
  await unchangedConflict(db, client, "undo")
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

it("自定义列按实际阶段回退，双轨撤销重做保留主线待回报，外部变更后拒绝回放", async (t) => {
  const { app, db, make, req } = setup(t)
  const project = await req("POST", "/projects", { name: "分列" }, 201)
  await req("PUT", "/projects/" + project.id + "/board-mode", { mode: "custom" })
  const task = await make("task", "逐列回退", project.id)
  const view = { track: "project", filter: project.id }
  const column = async (name: string, ...boundStages: string[]) => (await req("POST", "/board/columns", {
    scope: "project", projectId: project.id, name, boundStages,
  }, 201)).id
  const testing = await column("测试", "testing")
  const coding = await column("开发", "coding")
  const reviewPlan = await column("方案评审", "review_plan", "plan")
  const plan = await column("规划", "plan")
  const move = (toColumnId: string) => {
    const current = node(db, task.id)
    return {
      view, taskId: task.id, fromColumnId: current.boardColumnId, toColumnId,
      expectedStageRevision: current.stageRevision,
    }
  }
  await req("POST", "/board/moves", move(testing))
  db.prepare(`INSERT INTO t3_thread_links(id,stream_id,t3_thread_id,is_stage_writer,sync_state,awaiting_report,last_summary)
    VALUES('link',?,'thread',1,'stage_pending',1,'上次回报')`).run(task.streamId)
  const link = () => db.prepare("SELECT * FROM t3_thread_links WHERE id='link'").get()
  const pending = link()
  const client = tab(app, project.id)
  const check = (local: string, global: string, stage: string, revision: number) => {
    const n = node(db, task.id)
    assert.deepEqual([n.boardColumnId, n.globalBoardColumnId, n.stage, n.stageRevision, n.roundNo],
      [local, global, stage, revision, 1])
    assert.deepEqual(link(), pending)
  }
  await client.edit("POST", "/board/moves", move(coding))
  check(coding, "global_build", "coding", 3)
  await req("POST", "/board/moves", move(testing), 409)
  await client.edit("POST", "/board/moves", move(reviewPlan))
  check(reviewPlan, "global_plan", "review_plan", 4)
  await client.undo()
  check(coding, "global_build", "coding", 5)
  await client.redo()
  check(reviewPlan, "global_plan", "review_plan", 6)
  await client.edit("POST", "/board/moves", move(plan))
  check(plan, "global_plan", "plan", 7)
  const history = db.prepare(`SELECT h.from_stage,h.to_stage,h.action,a.actor_kind FROM stage_history h
    JOIN activity_events a ON a.id=h.activity_event_id WHERE h.stream_id=? AND h.stage_revision>2
    ORDER BY h.stage_revision`).all(task.streamId)
  assert.deepEqual(history.map((row) => Object.values(row)), [
    ["testing", "coding", "entered", "human"], ["coding", "review_plan", "entered", "human"],
    ["review_plan", "coding", "entered", "human"], ["coding", "review_plan", "entered", "human"],
    ["review_plan", "plan", "entered", "human"],
  ])
  db.exec("UPDATE t3_thread_links SET awaiting_report=0, sync_state='synced' WHERE id='link'")
  await unchangedConflict(db, client, "undo")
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

it("删除项目阻断本项目和全局记录中的撤销与重做，其他项目仍可操作", async (t) => {
  const { app, db, req, make } = setup(t)
  const { id } = await req("POST", "/projects", { name: "暂存" }, 201)
  const other = await req("POST", "/projects", { name: "保留" }, 201)
  const a = await make("note", "甲", id)
  const b = await make("note", "乙", id)
  const c = await make("note", "丙", other.id)
  const local = tab(app, id)
  const global = tab(app, "all", local.session)
  const keep = tab(app, other.id, local.session)
  await local.edit("POST", "/frames", { projectId: id, title: "临时框", x: 0, y: 0, width: 300, height: 300 }, 201)
  await local.undo()
  await global.edit("POST", "/edges", { sourceNodeId: a.id, targetNodeId: b.id }, 201)
  await keep.edit("PATCH", "/nodes/" + c.id, { importance: 2 })
  await req("DELETE", "/projects/" + id)
  const before = snapshot(db)
  await local.redo(409)
  await global.undo(409)
  assert.deepEqual(snapshot(db), before)
  await keep.undo()
  assert.equal(node(db, c.id).importance, 0)
})

it("项目删除后仍能撤销和重做全局删列，不能回放删除前对该项目的操作", async (t) => {
  const { app, db, req, make } = setup(t)
  const { id } = await req("POST", "/projects", { name: "保留原任务" }, 201)
  const task = await make("task", "随全局泳道迁移", id)
  const global = tab(app, "all")
  await global.edit("PATCH", "/nodes/" + task.id, { importance: 2 })
  await req("DELETE", "/projects/" + id)
  const path = "/board/columns/" + task.globalBoardColumnId
  const { replacementColumnId } = await global.edit("DELETE", path, {})
  const current = () => db.prepare(
    "SELECT board_column_id,global_board_column_id FROM nodes WHERE id=?",
  ).get(task.id)
  await global.undo()
  assert.deepEqual(Object.values(current()!), [task.boardColumnId, task.globalBoardColumnId])
  await unchangedConflict(db, global, "undo")
  await global.redo()
  assert.deepEqual(Object.values(current()!), [replacementColumnId, replacementColumnId])
  assert.deepEqual(await req("GET", "/projects"), [])
  await req("POST", "/projects/" + id + "/restore")
  assert.equal(node(db, task.id).importance, 2)
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
})

it("一次删除框、归档卡片、解除合并拆分派生和引用，反复回放保留原顺序、落点和执行历史", async (t) => {
  const { app, db, make, req } = setup(t)
  const client = tab(app)
  const first = await make("proposal", "第一条来源")
  const second = await make("idea", "第二条来源")
  const { children } = await req("POST", "/evolution/split", {
    sourceId: second.id, children: [{ title: "拆分一" }, { title: "拆分二" }],
  }, 201)
  const parent = await req("POST", "/evolution/merge", { sourceIds: [first.id, second.id], title: "需求" }, 201)
  const child = await req("POST", "/requirements/" + parent.id + "/tasks", { title: "任务" }, 201)
  const archived = await make("note", "归档")
  const frame = await req("POST", "/frames", { title: "框", x: 0, y: 0, width: 500, height: 400 }, 201)
  await req("PATCH", "/canvas/layout", {
    space: "none", frames: [],
    nodes: [{ id: first.id, frameId: frame.id, x: 42, y: 120, expectedLayoutRevision: 1 }],
  })
  await req("POST", "/edges", {
    sourceNodeId: first.id, targetNodeId: child.id, sourceSide: "bottom", targetSide: "right",
  }, 201)
  const edges = () => db.prepare("SELECT * FROM node_edges ORDER BY id").all()
  const original = edges()
  const removed = original.filter((e) => e.source_node_id === first.id ||
    e.target_node_id === children[0].id || e.target_node_id === child.id)
  const kept = original.filter((e) => !removed.includes(e))
  const events = db.prepare("SELECT * FROM activity_events ORDER BY rowid").all()
  const history = db.prepare("SELECT * FROM stage_history").all()
  const canvas = () => req("GET", "/canvas?space=none")
  const process = () => req("GET", "/tasks/" + child.id + "/process")
  await client.edit("POST", "/canvas/delete", {
    space: "none", nodeIds: [archived.id], edgeIds: removed.map((e) => e.id), frameIds: [frame.id],
  })
  for (let round = 0; round < 2; round++) {
    const card = node(db, first.id)
    assert.deepEqual([card.status, card.x, card.y, card.canvasFrameId], ["open", 42, 120, null])
    assert.equal(node(db, second.id).status, "merged")
    assert.deepEqual(edges(), kept)
    assert.equal((await process()).parent, null)
    assert.equal((await canvas()).progress[parent.id].total, 0)
    assert.equal((await canvas()).frames.length, 0)
    assert.equal((await canvas()).nodes.some((n: { id: string }) => n.id === archived.id), false)
    await client.undo()
    assert.equal(client.state().undo, null)
    assert.deepEqual(edges(), original)
    assert.equal(node(db, first.id).status, "merged")
    assert.equal(node(db, first.id).canvasFrameId, frame.id)
    assert.equal(node(db, archived.id).archivedAt, null)
    assert.equal((await canvas()).progress[parent.id].total, 1)
    assert.deepEqual((await process()).sources.map((n: { id: string }) => n.id), [first.id, second.id])
    assert.equal((await req("GET", "/board?track=global&filter=all")).lineage[child.id].origin.id, first.id)
    await client.redo()
  }
  assert.deepEqual(db.prepare("SELECT * FROM activity_events ORDER BY rowid").all().slice(0, events.length), events)
  assert.deepEqual(db.prepare("SELECT * FROM stage_history").all(), history)
  await req("PATCH", "/canvas/layout", {
    space: "none", frames: [],
    nodes: [{ id: first.id, frameId: null, x: 200, y: 120, expectedLayoutRevision: node(db, first.id).layoutRevision }],
  })
  await unchangedConflict(db, client, "undo")
})

it("移除已完结来源的合并线不会重开卡片，混选归档端点时关联仍在", async (t) => {
  const { db, make, req } = setup(t)
  const a = await make("idea", "来源一")
  const b = await make("proposal", "来源二")
  const parent = await req("POST", "/evolution/merge", { sourceIds: [a.id, b.id], title: "已交付" }, 201)
  const task = await req("POST", "/requirements/" + parent.id + "/tasks", { title: "任务" }, 201)
  for (let rev = 1; rev <= 7; rev++)
    await req("POST", "/streams/" + task.streamId + "/stage", {
      expectedStageRevision: rev, action: rev === 7 ? "accept" : "advance",
    })
  await req("POST", "/requirements/" + parent.id + "/complete", {})
  const edges = db.prepare("SELECT id,source_node_id FROM node_edges WHERE relation='merge'").all()
  const result = await req("POST", "/canvas/delete", {
    space: "none", nodeIds: [b.id], edgeIds: edges.map((e) => e.id),
  })
  assert.deepEqual(result.edgeIds, [edges.find((e) => e.source_node_id === a.id)!.id])
  assert.equal(node(db, a.id).status, "completed")
  assert.equal(node(db, parent.id).status, "completed")
  assert.equal((await req("GET", "/nodes/" + parent.id)).sources[0].id, b.id)
})

it("原卡已转换时拒绝回放旧的演进关系、颜色或归档，转换本身不写入撤销记录", async (t) => {
  const { db, req, make, app } = setup(t)
  const client = tab(app)
  const parent = await make("requirement", "需求")
  const child = await req("POST", "/requirements/" + parent.id + "/tasks", { title: "任务" }, 201)
  const link = db.prepare("SELECT id FROM node_edges").get()!
  await client.edit("POST", "/canvas/delete", { space: "none", nodeIds: [], edgeIds: [link.id] })
  const color = tab(app)
  await color.edit("PATCH", "/nodes/" + child.id, { cardColor: "primary" })
  await color.edit("PATCH", "/nodes/" + child.id, { cardColor: null })
  const archive = tab(app)
  await archive.edit("DELETE", "/nodes/" + child.id, {})
  await archive.undo()
  const { header } = await client.request("POST", "/nodes/" + child.id + "/convert", {
    space: "none", fromKind: "task", toKind: "requirement", expectedBodyRevision: 1,
  })
  assert.equal(header, null)
  await unchangedConflict(db, client, "undo")
  await unchangedConflict(db, color, "undo")
  await unchangedConflict(db, archive, "redo")
})

it("解除关系后重新合并，旧撤销不能覆盖新来源和状态", async (t) => {
  const { db, req, make, app } = setup(t)
  const client = tab(app)
  const a = await make("idea", "来源一")
  const b = await make("proposal", "来源二")
  const c = await make("proposal", "来源三")
  await req("POST", "/evolution/merge", { sourceIds: [a.id, b.id], title: "旧需求" }, 201)
  const edge = db.prepare("SELECT id FROM node_edges WHERE source_node_id=?").get(a.id)!
  await client.edit("POST", "/canvas/delete", { space: "none", nodeIds: [], edgeIds: [edge.id] })
  await req("POST", "/evolution/merge", { sourceIds: [a.id, c.id], title: "新需求" }, 201)
  await unchangedConflict(db, client, "undo")
})

it("引用禁止自连、重复、跨空间和无效方向，新旧请求均能保存并撤销重做", async (t) => {
  const { db, req, make, app } = setup(t)
  const client = tab(app)
  const a = await make("idea", "甲"), b = await make("proposal", "乙")
  const space = await req("POST", "/projects", { name: "项目" }, 201)
  const other = await make("note", "其他", space.id)
  const input = { sourceNodeId: a.id, targetNodeId: b.id }
  await req("POST", "/edges", { ...input, targetNodeId: a.id }, 409)
  await req("POST", "/edges", { ...input, targetNodeId: other.id }, 409)
  await req("POST", "/edges", { ...input, sourceSide: "corner" }, 422)
  await req("POST", "/edges", { ...input, targetSide: null }, 422)
  await client.edit("POST", "/edges", { ...input, sourceSide: "top", targetSide: "bottom" }, 201)
  await req("POST", "/edges", input, 409)
  const read = () => db.prepare("SELECT * FROM node_edges").all()
  const expected = read()
  await client.undo()
  assert.deepEqual(read(), [])
  await client.redo()
  assert.deepEqual(read(), expected)
  await client.undo()
  await req("POST", "/edges", input, 201)
  assert.deepEqual([read()[0].source_side, read()[0].target_side], ["right", "left"])
  await unchangedConflict(db, client, "redo")
})

it("边框开启、调色、关闭逐步撤销重做，保留独立修改的底色、正文版本与进度", async (t) => {
  const { db, app, make, req } = setup(t)
  const client = tab(app)
  const task = await make("task", "调整边框")
  const path = "/nodes/" + task.id
  await client.edit("PATCH", path, { borderWidth: 2, borderColor: null })
  const step = client.state().undo!
  assert.equal(step.label, "调整卡片边框")
  await client.edit("PATCH", path, { borderWidth: 2 })
  assert.deepEqual(client.state().undo, step)
  await client.edit("PATCH", path, { borderColor: "#123456" })
  await client.edit("PATCH", path, { borderWidth: 0 })
  await req("PATCH", path, { cardColor: "pink", cardWash: "fade" })
  const check = (width: number, color: string | null) => {
    const n = node(db, task.id)
    assert.deepEqual([n.borderWidth, n.borderColor, n.cardColor, n.cardWash], [width, color, "pink", "fade"])
    assert.deepEqual([n.bodyRevision, n.lastProgressAt], [task.bodyRevision, task.lastProgressAt])
  }
  check(0, "#123456")
  await client.undo()
  check(2, "#123456")
  await client.undo()
  check(2, null)
  await client.undo()
  check(0, null)
  await client.redo()
  await client.redo()
  await client.redo()
  check(0, "#123456")
})

it("卡色和深浅一起撤销重做，同值不移栈，单字段配色也使用配色标签", async (t) => {
  const { db, app, make } = setup(t)
  const client = tab(app)
  const task = await make("task", "配色历史")
  const path = "/nodes/" + task.id
  const read = () => {
    const item = node(db, task.id)
    assert.equal(item.bodyRevision, task.bodyRevision)
    assert.equal(item.lastProgressAt, task.lastProgressAt)
    return [item.cardColor, item.cardWash]
  }
  const scheme = { cardColor: "mocha", cardWash: "deeper" }
  await client.edit("PATCH", path, scheme)
  const step = client.state().undo!
  assert.equal(step.label, "调整卡片配色")
  await client.edit("PATCH", path, scheme)
  assert.deepEqual(client.state().undo, step)
  await client.undo()
  assert.deepEqual(read(), [null, null])
  assert.equal(client.state().undo, null)
  await client.edit("PATCH", path, { cardColor: null, cardWash: null })
  assert.deepEqual(client.state().redo, step)
  await client.redo()
  assert.deepEqual(read(), ["mocha", "deeper"])
  for (const patch of [{ cardColor: "#123abc" }, { cardWash: "fade" }]) {
    await client.edit("PATCH", path, patch)
    assert.equal(client.state().undo?.label, "调整卡片配色")
    await client.undo()
    assert.deepEqual(read(), ["mocha", "deeper"])
  }
  await client.edit("PATCH", path, { cardWash: null, importance: 6 })
  assert.equal(client.state().undo?.label, "调整任务")
  for (const patch of [{ targetVersion: "v2" }, { title: "新标题" }, { bodyMd: "新正文" }]) {
    const result = await client.request("PATCH", path, {
      ...patch, cardColor: null, expectedBodyRevision: node(db, task.id).bodyRevision,
    })
    assert.equal(result.header, null)
  }
})

it("非 Task 的卡片图标、HEX 色和双轴属性均能分别撤销重做", async (t) => {
  const { db, app, make } = setup(t)
  const client = tab(app)
  const card = await make("idea", "调色")
  const path = "/nodes/" + card.id
  const read = () => {
    const n = node(db, card.id)
    return [n.icon, n.iconColor, n.cardColor, n.importance, n.urgency]
  }
  const original = read()
  await client.edit("PATCH", path, { icon: "star", iconColor: "blue", cardColor: "#0022ff" })
  const colored = read()
  await client.edit("PATCH", path, { importance: 2, urgency: 3 })
  const rated = read()
  assert.deepEqual(rated, ["star", "blue", "#0022ff", 2, 3])
  await client.undo()
  assert.deepEqual(read(), colored)
  await client.undo()
  assert.deepEqual(read(), original)
  await client.redo()
  await client.redo()
  assert.deepEqual(read(), rated)
})
