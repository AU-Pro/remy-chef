import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { it, type TestContext } from "node:test"
import {
  Canvas, CanvasImage, ConvertResult, Detail, mediaUrl, Process, WorkNode,
} from "../packages/shared/src"
import { initializeSeed } from "../apps/server/src/db/seed"
import { node, nodes } from "../apps/server/src/domain/model"
import { fileSetup, png, snapshot } from "./support"

function workspace(t: TestContext) {
  const fixture = fileSetup(t)
  const { req, upload } = fixture
  async function image(projectId: string | null = null) {
    const { url } = await (await upload(png)).json()
    return CanvasImage.parse(await req("POST", "/canvas/images", { projectId, url, x: -12.5, y: 80 }, 201))
  }
  const canvas = async (space = "none") => Canvas.parse(await req("GET", "/canvas?space=" + space))
  const card = async (id: string) => Detail.parse(await req("GET", "/nodes/" + id)).node
  return { ...fixture, image, canvas, card }
}

it("先上传再放图，布局版本、空间与归档校验失败时整批回滚", async (t) => {
  const { image, req, canvas, make, db, mediaDir } = workspace(t)
  const { id: projectId } = await req("POST", "/projects", { name: "设计" }, 201)
  const input = { projectId, x: 1, y: 2 }
  await req("POST", "/canvas/images", { ...input, url: "https://example.com/a.png" }, 422)
  const missing = await req("POST", "/canvas/images", { ...input, url: mediaUrl(randomUUID()) }, 409)
  assert.equal(missing.error.code, "media_unavailable")
  const a = await image(), b = await image(projectId)
  assert.deepEqual((await canvas()).images, [a])
  assert.deepEqual((await canvas(projectId)).images, [b])
  assert.deepEqual((await canvas()).nodes, [])
  const n = await make("note", "一起移动")
  const move = { id: a.id, x: 125, y: -48, expectedLayoutRevision: 1 }
  const layout = { space: "none", frames: [], images: [move], nodes: [{ ...move, id: n.id, frameId: null }] }
  const moved = Canvas.parse(await req("PATCH", "/canvas/layout", layout))
  assert.deepEqual(moved.images, [{ ...a, x: move.x, y: move.y, layoutRevision: 2 }])
  assert.deepEqual(await canvas(), moved)
  const before = snapshot(db)
  const retry = { ...layout, nodes: [{ ...layout.nodes[0], x: 300, expectedLayoutRevision: 2 }] }
  const conflict = await req("PATCH", "/canvas/layout", retry, 409)
  assert.equal(conflict.error.code, "revision_conflict")
  assert.deepEqual(conflict.error.details, moved)
  await req("PATCH", "/canvas/layout", { ...retry, images: [{ ...move, id: b.id }] }, 409)
  await req("PATCH", "/canvas/layout", { ...retry, images: [move, move] }, 422)
  const remove = { space: "none", nodeIds: [n.id], edgeIds: [] }
  await req("POST", "/canvas/delete", { ...remove, imageIds: [a.id, b.id] }, 409)
  await req("POST", "/canvas/delete", { ...remove, imageIds: [a.id, a.id] }, 422)
  assert.deepEqual(snapshot(db), before)
  await req("POST", "/canvas/delete", { ...remove, imageIds: [a.id] })
  assert.deepEqual((await canvas()).images, [])
  assert.deepEqual((await canvas()).nodes, [])
  await req("PATCH", "/canvas/layout", { ...retry, nodes: [] }, 404)
  rmSync(join(mediaDir, b.url.slice(-36) + ".png"))
  const unavailable = await req("POST", "/nodes", {
    projectId, nodeKind: "requirement", title: "缺图", imageIds: [b.id],
  }, 409)
  assert.equal(unavailable.error.code, "media_unavailable")
  assert.deepEqual((await canvas(projectId)).nodes, [])
})

it("同图复用按各自顺序读回，正文图独立，换序共用正文版本，归档后仅原卡能保留或解除", async (t) => {
  const { db, req, image, canvas, card, upload } = workspace(t)
  const a = await image(), b = await image()
  const { url } = await (await upload(png)).json()
  const bodyMd = "图 1 和图2，不改写。![](" + url + ")"
  const input = { nodeKind: "requirement", title: "界面", bodyMd }
  const first = WorkNode.parse(await req("POST", "/nodes", { ...input, imageIds: [b.id, a.id] }, 201))
  const second = WorkNode.parse(await req("POST", "/nodes", { ...input, imageIds: [a.id, b.id] }, 201))
  assert.deepEqual(first.images, [b, a])
  assert.deepEqual(node(db, first.id).images, [b, a])
  assert.deepEqual((await card(second.id)).images, [a, b])
  assert.equal((await canvas()).images!.length, 2)
  const prepare = t.mock.method(db, "prepare")
  assert.deepEqual(nodes(db, "1 ORDER BY n.rowid").map((n) => n.images), [[b, a], [a, b]])
  assert.equal(prepare.mock.calls.filter(({ arguments: [sql] }) => sql.includes("FROM node_images")).length, 1)
  prepare.mock.restore()
  const path = "/nodes/" + first.id
  await req("PATCH", path, { imageIds: [] }, 422)
  await req("PATCH", path, { imageIds: [a.id, a.id], expectedBodyRevision: 1 }, 422)
  await req("POST", "/canvas/delete", { space: "none", nodeIds: [], edgeIds: [], imageIds: [a.id] })
  assert.deepEqual((await canvas()).images, [b])
  const archived = (await card(first.id)).images![1]
  assert.ok(archived.archivedAt)
  assert.equal(archived.url, a.url)
  const edited = await req("PATCH", path, { imageIds: [a.id, b.id], expectedBodyRevision: 1 })
  assert.deepEqual(edited.images, [archived, b])
  assert.equal(edited.bodyRevision, 2)
  assert.equal(edited.bodyMd, bodyMd)
  const stale = await req("PATCH", path, { imageIds: [], bodyMd: "覆盖", expectedBodyRevision: 1 }, 409)
  assert.equal(stale.error.code, "revision_conflict")
  assert.deepEqual(stale.error.details, edited)
  const saved = await req("PATCH", path, { title: "改名", expectedBodyRevision: 2 })
  assert.deepEqual(saved.images, [archived, b])
  const copy = await req("POST", path + "/duplicate", {}, 201)
  assert.deepEqual(copy.images, [b])
  const cleared = await req("PATCH", path, { imageIds: [], expectedBodyRevision: 3 })
  assert.deepEqual(cleared.images, [])
  const before = snapshot(db)
  await req("PATCH", path, { imageIds: [a.id], expectedBodyRevision: 4 }, 409)
  await req("POST", "/nodes", { ...input, imageIds: [a.id] }, 409)
  assert.deepEqual(snapshot(db), before)
  assert.deepEqual((await card(second.id)).images, [archived, b])
})

it("议题和提案转需求可选图，原地转换保序，派生子任务只读直属需求，跨项目和旧版本不能覆盖", async (t) => {
  const { db, req, image, make, card } = workspace(t)
  const { id: projectId } = await req("POST", "/projects", { name: "设计" }, 201)
  const local = await image(projectId), other = await image()
  const convert = (n: WorkNode, toKind: string, imageIds?: string[], status = 200) =>
    req("POST", "/nodes/" + n.id + "/convert", {
      fromKind: n.nodeKind, toKind, space: projectId, expectedBodyRevision: n.bodyRevision, imageIds,
    }, status)
  for (const kind of ["idea", "proposal"]) {
    const source = await make(kind, "来源", projectId)
    const before = snapshot(db)
    await convert(source, "requirement", [other.id], 409)
    assert.deepEqual(snapshot(db), before)
    const requirement = await convert(source, "requirement", [local.id])
    assert.equal(requirement.id, source.id)
    assert.equal(requirement.bodyRevision, 2)
    assert.deepEqual(requirement.images, [local])
    await convert({ ...requirement, bodyRevision: 1 }, "task", undefined, 409)
    const direct = await convert(requirement, "task")
    assert.deepEqual(direct.images, [local])
    const proposal = await convert(await convert(direct, "requirement"), "proposal")
    assert.deepEqual(proposal.images, [local])
    const restored = await convert(proposal, "requirement")
    const child = await req("POST", "/requirements/" + restored.id + "/tasks", { title: "执行" }, 201)
    const process = Process.parse(await req("GET", "/tasks/" + child.id + "/process"))
    assert.deepEqual(process.parent!.images, [local])
    assert.deepEqual(process.node.images, [])
    await req("PATCH", "/nodes/" + restored.id, {
      imageIds: [other.id], expectedBodyRevision: 2, bodyMd: "不应写入",
    }, 409)
    assert.deepEqual(await card(restored.id), process.parent)
  }
})

it("草稿按目标空间校验，单篇和树只给父需求选图，批量逐条保存且失败全部回滚", async (t) => {
  const { db, req, image, canvas } = workspace(t)
  const { id: projectId } = await req("POST", "/projects", { name: "接收方" }, 201)
  const a = await image(projectId), b = await image(projectId), foreign = await image()
  const draft = await req("POST", "/drafts", { title: "草稿", bodyMd: "正文" }, 201)
  const path = "/drafts/" + draft.id + "/convert"
  const input = { projectId, nodeKind: "requirement", expectedRevision: 1, mode: "batch", after: "keep" }
  const first = { title: "甲", imageIds: [b.id, a.id] }
  const second = { title: "乙", imageIds: [a.id] }
  const before = snapshot(db)
  await req("POST", path, { ...input, items: [first, { ...second, imageIds: [foreign.id] }] }, 409)
  await req("POST", path, { ...input, items: [first], imageIds: [a.id] }, 422)
  await req("POST", path, { ...input, mode: "tree", items: [first] }, 422)
  assert.deepEqual(snapshot(db), before)
  const batch = ConvertResult.parse(await req("POST", path, { ...input, items: [first, second] }, 201))
  assert.deepEqual(batch.created.map((n) => n.images), [[b, a], [a]])
  const single = ConvertResult.parse(await req("POST", path, {
    ...input, mode: "single", items: [{ title: "单篇" }], imageIds: [a.id], expectedRevision: 2,
  }, 201))
  assert.deepEqual(single.created[0].images, [a])
  const tree = ConvertResult.parse(await req("POST", path, {
    ...input, mode: "tree", items: [{ title: "任务一" }, { title: "任务二" }],
    imageIds: [a.id, b.id], expectedRevision: 3, wrapInFrame: true,
  }, 201))
  assert.deepEqual(tree.created.map((n) => n.images), [[a, b], [], []])
  assert.equal((await canvas(projectId)).nodes.length, 6)
  assert.deepEqual((await canvas()).nodes, [])
})

it("清空和重载示例保留图片、已引用的卡片、挡板及所在项目，归档项目后隐藏并可还原", async (t) => {
  const { db, req, image, card, canvas } = workspace(t)
  initializeSeed(db)
  const projectId = "seed_project_1"
  const a = await image(projectId), b = await image("seed_project_2")
  await req("PATCH", "/nodes/seed_node_5", { imageIds: [a.id], expectedBodyRevision: 1 })
  const task = await card("seed_node_11")
  const divider = await req("POST", "/board/dividers", {
    columnId: task.boardColumnId, afterTaskId: task.id, projectId: null,
  }, 201)
  for (const op of ["clear", "reload"]) {
    await req("POST", "/seed/" + op)
    assert.deepEqual((await card("seed_node_5")).images, [a])
    assert.deepEqual((await canvas("seed_project_2")).images, [b])
    assert.deepEqual((await req("GET", "/board?track=global&filter=all")).dividers, [divider])
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
  }
  await req("DELETE", "/projects/" + projectId)
  await req("GET", "/canvas?space=" + projectId, undefined, 404)
  await req("POST", "/canvas/images", { projectId, url: a.url, x: 1, y: 2 }, 404)
  await req("POST", "/projects/" + projectId + "/restore")
  assert.deepEqual((await canvas(projectId)).images, [a])
  assert.deepEqual((await card("seed_node_5")).images, [a])
})
