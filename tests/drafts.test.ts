import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { Canvas, ConvertResult, detectStrategy, MdDraft, splitDraft, type SplitStrategy } from "../packages/shared/src"
import { setup, snapshot } from "./support"

describe("MD 草稿与转换", () => {
  it("创建、读取、编辑、筛选、按置顶与更新时间排序、删除", async (t) => {
    const { db, req } = setup(t)
    const p = await req("POST", "/projects", { name: "草稿项目" }, 201)
    const first = MdDraft.parse(await req("POST", "/drafts", {}, 201))
    const second = MdDraft.parse(await req("POST", "/drafts", { title: "第二篇", projectId: p.id }, 201))
    assert.deepEqual(
      [first.title, first.bodyMd, first.status, first.revision, first.pinned, first.projectId, first.links],
      ["未命名草稿", "", "active", 1, false, null, []],
    )
    assert.equal(second.projectName, p.name)
    assert.deepEqual(await req("GET", "/drafts/" + first.id), first)
    const firstPath = "/drafts/" + first.id
    const secondPath = "/drafts/" + second.id
    const ids = async (status?: string) =>
      (await req("GET", "/drafts" + (status ? "?status=" + status : ""))).map((d: MdDraft) => d.id)

    db.exec("UPDATE md_drafts SET updated_at='2020-01-01T00:00:00.000Z'")
    db.prepare("UPDATE md_drafts SET updated_at='2021-01-01T00:00:00.000Z' WHERE id=?").run(second.id)
    assert.deepEqual(await ids(), [second.id, first.id])
    const pinned = await req("PATCH", firstPath, { pinned: true, expectedRevision: 99 })
    assert.equal(pinned.revision, 1)
    db.prepare("UPDATE md_drafts SET updated_at='2020-01-01T00:00:00.000Z' WHERE id=?").run(first.id)
    assert.deepEqual(await ids(), [first.id, second.id])

    const missingRevision = await req("PATCH", firstPath, { bodyMd: "正文" }, 422)
    assert.equal(missingRevision.error.code, "invalid_input")
    const edited = await req("PATCH", firstPath, { title: " 新标题 ", bodyMd: "# 正文", expectedRevision: 1, projectId: p.id })
    assert.deepEqual([edited.title, edited.bodyMd, edited.revision, edited.projectName], ["新标题", "# 正文", 2, p.name])
    const stale = await req("PATCH", firstPath, { bodyMd: "过期内容", expectedRevision: 1 }, 409)
    assert.equal(stale.error.code, "revision_conflict")
    assert.deepEqual(stale.error.details, edited)

    const archived = await req("PATCH", firstPath, { status: "archived" })
    assert.ok(archived.archivedAt)
    assert.equal(archived.revision, 2)
    assert.deepEqual(await ids(), [second.id])
    assert.deepEqual(await ids("active"), [second.id])
    assert.deepEqual(await ids("archived"), [first.id])
    assert.deepEqual(await ids("converted"), [])
    assert.deepEqual(await ids("all"), [first.id, second.id])
    await req("GET", "/drafts?status=invalid", undefined, 422)
    const restored = await req("PATCH", firstPath, { status: "active", projectId: null })
    assert.deepEqual([restored.status, restored.archivedAt, restored.projectId, restored.projectName], ["active", null, null, null])
    assert.deepEqual(await req("DELETE", secondPath), { id: second.id })
    await req("GET", secondPath, undefined, 404)
    await req("DELETE", secondPath, undefined, 404)
  })

  it("整篇转换在无项目空间创建节点并记录事件与草稿链接", async (t) => {
    const { db, req, make } = setup(t)
    const draft = await req("POST", "/drafts", { title: "原稿", bodyMd: "整篇内容" }, 201)
    const archived = await make("note", "已归档")
    db.prepare("UPDATE nodes SET x=10000 WHERE id=?").run(archived.id)
    await req("DELETE", "/nodes/" + archived.id)
    const result = ConvertResult.parse(await req("POST", "/drafts/" + draft.id + "/convert", {
      expectedRevision: 1, projectId: null, nodeKind: "idea", mode: "single",
      title: "转换标题", items: [{ title: draft.title }],
    }, 201))
    const [created] = result.created
    assert.equal(result.created.length, 1)
    assert.deepEqual([created.nodeKind, created.title, created.bodyMd, created.x, created.y], ["idea", "转换标题", "整篇内容", 80, 80])
    assert.equal(result.frameId, null)
    assert.equal(result.draft.revision, 2)
    assert.equal(result.draft.status, "converted")
    assert.ok(result.draft.convertedAt)
    assert.deepEqual(result.draft.links, [{
      id: created.id, title: created.title, nodeKind: "idea", archived: false, stage: null, exists: true,
    }])
    const evidence = db.prepare("SELECT node_id,payload_json FROM activity_events WHERE type='draft.converted'").all()
    assert.deepEqual(evidence.map((e) => [e.node_id, JSON.parse(String(e.payload_json))]), [[created.id, { draftId: draft.id }]])

    await req("DELETE", "/nodes/" + created.id)
    const path = "/drafts/" + draft.id
    assert.equal((await req("GET", path)).links[0].archived, true)
    assert.equal((await req("GET", path)).links[0].exists, true)
    db.prepare("DELETE FROM nodes WHERE id=?").run(created.id)
    const [removed] = MdDraft.parse(await req("GET", path)).links
    assert.equal(removed.id, created.id)
    assert.equal(removed.exists, false)
  })

  it("批量转换从空间右侧排放提案并按卡片边界加框", async (t) => {
    const { db, req, make } = setup(t)
    const project = await req("POST", "/projects", { name: "批量项目" }, 201)
    const anchored = await make("idea", "用来测试排放", project.id)
    db.prepare("UPDATE nodes SET x=600 WHERE id=?").run(anchored.id)
    const existing = await req("POST", "/frames", {
      projectId: project.id, title: "已有框", x: 500, y: 40, width: 250, height: 180,
    }, 201)
    const draft = await req("POST", "/drafts", { title: "拆分草稿" }, 201)
    const result = ConvertResult.parse(await req("POST", "/drafts/" + draft.id + "/convert", {
      expectedRevision: 1, projectId: project.id, nodeKind: "proposal", mode: "batch",
      wrapInFrame: true, items: [{ title: "一", bodyMd: "第一段" }, { title: "二" }],
    }, 201))
    assert.deepEqual(result.created.map((n) => [n.nodeKind, n.x, n.y, n.bodyMd, n.canvasFrameId]), [
      ["proposal", 928, 80, "第一段", result.frameId],
      ["proposal", 928, 176, "", result.frameId],
    ])
    const canvas = Canvas.parse(await req("GET", "/canvas?space=" + project.id))
    const frame = canvas.frames.find((f) => f.id === result.frameId)!
    assert.ok(frame.x > existing.x + existing.width)
    assert.equal(frame.title, "MD · 拆分草稿")
    assert.deepEqual([frame.x, frame.y, frame.width, frame.height], [904, 24, 304, 248])
    assert.equal(canvas.nodes.filter((n) => n.canvasFrameId === frame.id).length, 2)
  })

  it("树形转换保留全文，创建需求和子 Task 并把它们归到同一个框", async (t) => {
    const { req } = setup(t)
    const draft = await req("POST", "/drafts", { title: "草稿", bodyMd: "# 全文\n\n正文" }, 201)
    const result = ConvertResult.parse(await req("POST", "/drafts/" + draft.id + "/convert", {
      expectedRevision: 1, projectId: null, nodeKind: "requirement", mode: "tree", title: "整理后的需求",
      wrapInFrame: true, items: [{ title: "任务一", bodyMd: "第一部分" }, { title: "任务二", bodyMd: "第二部分" }],
    }, 201))
    const [parent, ...children] = result.created
    assert.deepEqual([parent.nodeKind, parent.title, parent.bodyMd], ["requirement", "整理后的需求", draft.bodyMd])
    assert.deepEqual(children.map((n) => [n.nodeKind, n.title, n.stage]), [
      ["task", "任务一", "clarify"], ["task", "任务二", "clarify"],
    ])
    const canvas = Canvas.parse(await req("GET", "/canvas?space=none"))
    const frame = canvas.frames.find((f) => f.id === result.frameId)!
    assert.deepEqual([frame.x, frame.y, frame.width, frame.height], [56, 24, 600, 248])
    assert.equal(canvas.nodes.filter((n) => n.canvasFrameId === frame.id).length, 3)
    assert.deepEqual(
      new Set(canvas.edges.map((edge) => [edge.relation, edge.sourceNodeId, edge.targetNodeId].join("/"))),
      new Set(children.map((n) => ["derive", parent.id, n.id].join("/"))),
    )
    assert.deepEqual(canvas.progress[parent.id], { total: 2, completed: 0, ratio: 0 })
  })

  it("向现有需求派生 Task，拒绝跨项目和过期转换", async (t) => {
    const { db, req, make } = setup(t)
    const p = await req("POST", "/projects", { name: "需求项目" }, 201)
    const parent = await make("requirement", "已有需求", p.id)
    const draft = await req("POST", "/drafts", {}, 201)
    const path = "/drafts/" + draft.id + "/convert"
    const convert = {
      expectedRevision: 1, projectId: p.id, nodeKind: "task", mode: "batch",
      items: [{ title: "甲" }, { title: "乙" }], parentRequirementId: parent.id,
    }
    const before = snapshot(db)
    assert.equal((await req("POST", path, { ...convert, projectId: null }, 409)).error.code, "conflict")
    assert.equal((await req("POST", path, { ...convert, expectedRevision: 2 }, 409)).error.code, "revision_conflict")
    assert.deepEqual(snapshot(db), before)
    const batch = ConvertResult.parse(await req("POST", path, convert, 201))
    assert.equal(batch.frameId, null)
    assert.deepEqual(batch.created.map((n) => [n.x, n.y, n.canvasFrameId]), [[376, 100, null], [376, 196, null]])
    const single = ConvertResult.parse(await req("POST", path, {
      ...convert, expectedRevision: 2, mode: "single", items: [{ title: "丙" }],
    }, 201))
    assert.equal(single.created[0].y, 292)
    const { lineage } = await req("GET", "/board?track=global&filter=" + p.id)
    for (const task of [...batch.created, ...single.created]) {
      assert.deepEqual(lineage[task.id], {
        requirement: { id: parent.id, title: parent.title, nodeKind: "requirement", archived: false, stage: null },
        origin: null,
        sourceCount: 0,
      })
    }
    assert.deepEqual(single.draft.links.map((link) => link.id), [...batch.created, ...single.created].map((n) => n.id))
  })

  it("继续编辑、标记已转换、归档保留首次转换时间并追加链接", async (t) => {
    const { db, req } = setup(t)
    const draft = await req("POST", "/drafts", {}, 201)
    const path = "/drafts/" + draft.id + "/convert"
    const convert = { projectId: null, nodeKind: "note", mode: "single", items: [{ title: "新节点" }] }
    await req("POST", path, { ...convert, expectedRevision: 1 }, 422)
    const node = { ...convert, nodeKind: "proposal" }
    const kept = ConvertResult.parse(await req("POST", path, { ...node, expectedRevision: 1, after: "keep" }, 201))
    assert.deepEqual([kept.draft.status, kept.draft.revision, kept.draft.archivedAt], ["active", 2, null])
    assert.ok(kept.draft.convertedAt)

    const firstTime = "2020-01-01T00:00:00.000Z"
    db.prepare("UPDATE md_drafts SET converted_at=? WHERE id=?").run(firstTime, draft.id)
    const marked = ConvertResult.parse(await req("POST", path, { ...node, expectedRevision: 2, after: "mark_converted" }, 201))
    assert.deepEqual([marked.draft.status, marked.draft.revision, marked.draft.convertedAt, marked.draft.archivedAt], ["converted", 3, firstTime, null])
    assert.deepEqual(await req("GET", "/drafts?status=converted"), [marked.draft])
    assert.deepEqual(await req("GET", "/drafts"), [marked.draft])

    const archived = ConvertResult.parse(await req("POST", path, { ...node, expectedRevision: 3, after: "archive" }, 201))
    assert.deepEqual([archived.draft.status, archived.draft.revision, archived.draft.convertedAt], ["archived", 4, firstTime])
    assert.ok(archived.draft.archivedAt)
    const conversions = [kept, marked, archived]
    assert.deepEqual(conversions.map((result) => result.frameId), [null, null, null])
    assert.deepEqual(conversions.map((result) => result.created[0].x), [80, 408, 736])
    assert.deepEqual(archived.draft.links.map((link) => link.id), conversions.map((result) => result.created[0].id))
    assert.deepEqual(await req("GET", "/drafts"), [])
    assert.deepEqual(await req("GET", "/drafts?status=archived"), [archived.draft])
  })

  it("转换末尾失败时节点、框、事件和草稿一起回滚", async (t) => {
    const { db, req } = setup(t)
    const draft = await req("POST", "/drafts", {}, 201)
    const before = snapshot(db)
    db.exec("CREATE TRIGGER draft_fault BEFORE UPDATE ON md_drafts BEGIN SELECT RAISE(ABORT,'conversion failure'); END")
    const log = t.mock.method(console, "error", () => {})
    await req("POST", "/drafts/" + draft.id + "/convert", {
      expectedRevision: 1, projectId: null, nodeKind: "requirement", mode: "tree",
      items: [{ title: "需要回滚的子任务" }],
    }, 500)
    assert.match(String(log.mock.calls[0].arguments[0]), /conversion failure/)
    assert.deepEqual(snapshot(db), before)
  })
})

describe("MD 拆分", () => {
  const cases: {
    name: string
    md: string
    strategy: SplitStrategy
    items: ReturnType<typeof splitDraft>
    detected: SplitStrategy | null
  }[] = [
    {
      name: "二级标题优先，丢弃引言、保留三级标题及正文",
      md: "# 正文\r\n引言\r\n- 项目\r\n## 一\r\n\r\n 第一段\r\n### 三级标题\r\n- [ ] 甲\r\n- [ ] 乙\r\n## 二\r\n第二段 \r\n",
      strategy: "headings",
      items: [
        { title: "一", bodyMd: "第一段\n### 三级标题\n- [ ] 甲\n- [ ] 乙" },
        { title: "二", bodyMd: "第二段" },
      ],
      detected: "headings",
    },
    {
      name: "清单优先于列表，收纳缩进行，忽略顶级非清单行",
      md: "## 清单\n- [ ] 甲\n  子项\n\t更多说明\n- 普通列表\n  不属于甲\n- [x] 乙\n- [X] 丙",
      strategy: "checklist",
      items: [
        { title: "甲", bodyMd: "子项\n\t更多说明" },
        { title: "乙", bodyMd: "" },
        { title: "丙", bodyMd: "" },
      ],
      detected: "checklist",
    },
    {
      name: "列表接受三种顶级标记并跳过缩进项和空标题",
      md: "- 甲\n  - 子项\n* 乙\n1. 丙\n2. 丁\n-  ",
      strategy: "bullets",
      items: ["甲", "乙", "丙", "丁"].map((title) => ({ title, bodyMd: "" })),
      detected: "bullets",
    },
    {
      name: "空标题不会合并正文或影响检测，截断到 120 字",
      md: "## " + "字".repeat(121) + "\n留存\n##   \n丢弃",
      strategy: "headings",
      items: [{ title: "字".repeat(120), bodyMd: "留存" }],
      detected: null,
    },
    ...(["headings", "checklist", "bullets"] as const).map((strategy) => ({
      name: "空输入 · " + strategy, md: "", strategy, items: [], detected: null,
    })),
  ]
  for (const { name, md, strategy, items, detected } of cases)
    it(name, () => {
      assert.deepEqual(splitDraft(md, strategy), items)
      assert.equal(detectStrategy(md), detected)
    })
})
