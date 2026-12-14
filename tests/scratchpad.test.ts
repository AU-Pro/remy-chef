import assert from "node:assert/strict"
import { describe, it, type TestContext } from "node:test"
import type { MdDraft } from "../packages/shared/src"
import {
  ScratchpadStore,
  STORAGE_KEY,
  type LocalEntry,
} from "../apps/web/src/features/scratchpad/scratchpad-store"

class Conflict extends Error {
  constructor(readonly current?: MdDraft) {
    super("revision_conflict")
  }
}
class Offline extends TypeError {}
class Missing extends Error {}

const draft = (patch: Partial<MdDraft> = {}): MdDraft => ({
  id: "draft_1",
  title: "下周选题",
  bodyMd: "服务器正文",
  projectId: null,
  projectName: null,
  status: "active",
  revision: 1,
  pinned: false,
  convertedAt: null,
  archivedAt: null,
  links: [],
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...patch,
})

function memory(initial?: Record<string, LocalEntry>) {
  const data = new Map<string, string>()
  if (initial) data.set(STORAGE_KEY, JSON.stringify(initial))
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => { data.delete(k) },
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() { return data.size },
    read: () => Object.fromEntries([...data].filter(([key]) => key.startsWith("remy.scratchpad.entry."))
      .map(([key, value]) => [key.slice("remy.scratchpad.entry.".length), JSON.parse(value)])) as Record<string, LocalEntry>,
  }
}

type Call = { path: string; method: string; body: any }
function harness(
  t: TestContext,
  {
    storage = memory(),
    delay = 60_000,
    respond = (c: Call): unknown =>
      draft({ ...c.body, revision: (c.body.expectedRevision ?? 0) + 1 }),
  }: {
    storage?: ReturnType<typeof memory>
    delay?: number
    respond?: (c: Call) => unknown
  } = {},
) {
  const calls: Call[] = []
  const kept: Call[] = []
  const saved: MdDraft[] = []
  const cached = new Map<string, MdDraft>()
  const store = new ScratchpadStore({
    storage,
    delay,
    now: () => "2026-12-05T03:00:00.000Z",
    localId: () => "local_1",
    request: async <T>(path: string, method: string, body?: unknown) => {
      const call = { path, method, body }
      calls.push(call)
      const result = respond(call)
      if (result instanceof Error) throw result
      return result as T
    },
    isConflict: (e) => e instanceof Conflict,
    conflictDraft: (e) => (e instanceof Conflict ? e.current : undefined),
    isMissing: (e) => e instanceof Missing,
    isOffline: (e) => e instanceof Offline,
    keepalive: (path, body) => void kept.push({ path, method: "PATCH", body }),
    onSaved: (d) => { saved.push(d); cached.set(d.id, d) },
    onRemoved: (id) => { cached.delete(id) },
  })
  t.after(() => store.dispose())
  return { store, calls, kept, saved, cached, storage }
}

const entry = (patch: Partial<LocalEntry>): LocalEntry => ({
  title: "下周选题",
  bodyMd: "本机正文",
  baseRevision: 1,
  dirty: true,
  updatedAt: "2026-12-05T02:59:00.000Z",
  ...patch,
})

describe("9 · 草稿簿本地优先存储", () => {
  it("按更新时间固定空间当前页，刷新列表和置顶不切换正在写的稿", (t) => {
    const { store, storage } = harness(t)
    const newer = draft({ id: "recent", updatedAt: "2026-12-04" })
    store.merge([draft({ pinned: true }), newer])
    assert.equal(store.activeFor("none")?.id, newer.id)
    const later = draft({ id: "later", updatedAt: "2026-12-05" })
    const fresh = harness(t, { storage }).store
    fresh.merge([later, newer])
    assert.equal(fresh.activeFor(null)?.id, newer.id)
  })

  it("不同标签页分别保存两篇草稿，旧确认不会清掉较新的本机内容", async (t) => {
    const storage = memory()
    const a = harness(t, { storage }).store, b = harness(t, { storage }).store
    const first = draft(), second = draft({ id: "second", projectId: "p" })
    for (const store of [a, b]) store.merge([first, second])
    a.edit(first.id, { bodyMd: "A" })
    b.edit(second.id, { bodyMd: "B" })
    b.edit(first.id, { bodyMd: "A2" })
    await a.flush(first.id)
    assert.equal(storage.read()[first.id].bodyMd, "A2")
    assert.equal(storage.read()[second.id].bodyMd, "B")
  })

  it("同一空间只新建一次，转换后忽略旧稿并在重开时续建空白页", async (t) => {
    const storage = memory()
    const { store } = harness(t, { storage })
    const old = draft({ id: "old", updatedAt: "2025-01-01" })
    store.merge([old, draft()])
    assert.equal(store.activeFor(null)?.id, "draft_1")
    const fresh = harness(t, { storage, respond: () => draft({ id: "blank", bodyMd: "" }) })
    fresh.store.merge([old, draft({ status: "converted" })])
    assert.equal(fresh.store.activeFor(null), null)
    await Promise.all([fresh.store.ensurePage(null), fresh.store.ensurePage(null)])
    assert.equal(fresh.calls.length, 1)
    assert.equal(fresh.store.activeFor(null)?.id, "blank")
  })

  it("在线建稿失败保留错误可重试，离线稿上传后固定服务器 ID", async (t) => {
    let failure: Error | undefined = new Error("服务暂不可用")
    const { store, calls, storage } = harness(t, { respond: () => failure ?? draft({ id: "remote", projectId: "p" }) })
    await assert.rejects(store.ensurePage("p"), /服务暂不可用/)
    assert.equal(store.activeFor("p"), null)
    failure = new Offline()
    assert.equal(await store.ensurePage("p"), "local_1")
    assert.equal(store.activeFor("p")?.id, "local_1")
    failure = undefined
    await store.syncOffline()
    assert.equal(store.activeFor("p")?.id, "remote")
    assert.equal(storage.getItem("remy.scratchpad.page.p"), "remote")
    assert.equal(calls.length, 3)
  })
  it("转换收尾按源稿换页，其他窗口较新的缓存不会被删除或覆盖", async (t) => {
    const storage = memory()
    const a = harness(t, { storage, respond: () => draft({ id: "fresh", bodyMd: "" }) }).store
    const b = harness(t, { storage }).store
    const source = draft()
    const old = draft({ id: "old", updatedAt: "2025" })
    a.merge([source, old])
    b.merge([source, old])
    b.edit(source.id, { bodyMd: "另一个窗口在写" })
    await a.finishConversion(draft({ status: "converted", revision: 2 }), source)
    assert.equal(a.activeFor(null)?.id, "fresh")
    assert.equal(storage.read()[source.id]?.bodyMd, "另一个窗口在写")
  })

  it("两个标签页同时打开空白空间，只建一页并共享固定 ID", async (t) => {
    const storage = memory()
    const blank = draft({ id: "blank", projectId: "p", bodyMd: "" })
    const post = Promise.withResolvers<MdDraft>()
    const respond = ({ method }: Call) => method === "POST" ? post.promise : blank
    const a = harness(t, { storage, respond }), b = harness(t, { storage, respond })
    const ids = Promise.all([a.store.ensurePage("p"), b.store.ensurePage("p")])
    post.resolve(blank)
    assert.deepEqual(await ids, [blank.id, blank.id])
    assert.equal([...a.calls, ...b.calls].filter((c) => c.method === "POST").length, 1)
    assert.equal(b.store.activeFor("p")?.id, blank.id)
  })

  it("两个标签页同时上传离线页，只提交一次并保留上传途中另一个标签页的输入", async (t) => {
    const storage = memory({ local_1: entry({ baseRevision: 0 }) })
    storage.setItem("remy.scratchpad.page.none", "local_1")
    const post = Promise.withResolvers<MdDraft>()
    const remote = draft({ id: "uploaded", bodyMd: "本机正文" })
    const respond = ({ method, body }: Call) => method === "POST" ? post.promise :
      method === "PATCH" ? { ...remote, ...body, revision: 2 } : remote
    const a = harness(t, { storage, respond }), b = harness(t, { storage, respond })
    const uploading = Promise.all([a.store.syncOffline(), b.store.syncOffline()])
    b.store.edit("local_1", { bodyMd: "上传途中又写了一句" })
    post.resolve(remote)
    await uploading
    await a.store.flush(remote.id)
    assert.equal(a.store.server.get(remote.id)?.bodyMd, "上传途中又写了一句")
    assert.equal(await b.store.ensurePage(null), remote.id)
    assert.equal([...a.calls, ...b.calls].filter((c) => c.method === "POST").length, 1)
  })

  it("刷新后可以将已转换源稿的本机正文恢复到当前页，也可忽略", async (t) => {
    for (const restore of [true, false]) {
      const source = draft({ status: "converted", revision: 2, projectId: "p" })
      const blank = draft({ id: "blank", projectId: "p", bodyMd: "" })
      const storage = memory({ [source.id]: entry({ projectId: "p" }) })
      const { store, calls } = harness(t, { storage, respond: ({ body }) => ({ ...blank, ...body, revision: 2 }) })
      store.merge([source, blank])
      assert.equal(store.recoveryFor(null), undefined)
      const recovery = store.recoveryFor("p")!
      assert.equal(recovery.id, source.id)
      store.finishRecovery(recovery, restore ? blank : undefined)
      assert.equal(store.recoveryFor("p"), undefined)
      await store.flush(blank.id)
      assert.deepEqual(calls.map((c) => [c.path, c.body.bodyMd]), restore ? [["/drafts/blank", "本机正文"]] : [])
      assert.deepEqual(storage.read(), {})
    }
  })

  it("新建期间发出的旧列表不能删掉新稿和本机正文", async (t) => {
    const { store } = harness(t)
    const start = store.getVersion()
    const id = await store.create(null)
    store.merge([], start)
    assert.equal(store.list()[0].id, id)
    store.edit(id, { bodyMd: "还在打字" })
    store.merge([], start)
    assert.equal(store.view(id)?.bodyMd, "还在打字")
    assert.equal(store.state(id), "dirty")
    await store.flush(id)
    assert.equal(store.server.get(id)?.bodyMd, "还在打字")
  })

  it("正文与改归属按请求顺序写入和更新缓存，请求期间可以继续输入", async (t) => {
    for (const metadataFirst of [true, false]) {
      let allow!: () => void
      const gate = new Promise<void>((resolve) => { allow = resolve })
      let server = draft()
      const { store, calls, saved } = harness(t, { respond: async ({ body }) => {
        await gate
        server = { ...server, ...body, revision: server.revision + (body.expectedRevision ? 1 : 0) }
        return server
      } })
      store.merge([server])
      const start = store.getVersion()
      store.edit(server.id, { bodyMd: "初稿" })
      const move = () => store.patch(server.id, { projectId: "p" })
      const save = () => store.flush(server.id)
      const first = metadataFirst ? move() : save()
      const second = metadataFirst ? save() : move()
      assert.equal(calls.length, 1)
      store.edit(server.id, { bodyMd: "请求期间继续写" })
      allow()
      await Promise.all([first, second])
      await store.flush(server.id)
      store.merge([draft()], start)
      assert.equal(store.server.get(server.id)?.projectId, "p")
      assert.equal(store.view(server.id)?.bodyMd, "请求期间继续写")
      assert.deepEqual(saved.at(-1), server)
      assert.equal(calls.filter((c) => c.body.projectId).length, 1)
    }
  })

  it("PATCH B 期间撤回 A，旧 GET 返回 A 后仍然自动补存 A", async (t) => {
    const original = draft({ bodyMd: "A" })
    const first = Promise.withResolvers<MdDraft>()
    const resaved = Promise.withResolvers<void>()
    const { store, calls, storage } = harness(t, { delay: 1, respond: ({ body }) => {
      if (body.bodyMd === "B") return first.promise
      resaved.resolve()
      return draft({ ...body, revision: 3 })
    } })
    store.merge([original])
    const start = store.getVersion()
    store.edit(original.id, { bodyMd: "B" })
    const saving = store.flush(original.id)
    store.edit(original.id, { bodyMd: "A" })
    store.merge([original], start)
    assert.equal(storage.read()[original.id].bodyMd, "A")
    first.resolve(draft({ bodyMd: "B", revision: 2 }))
    await saving
    assert.equal(store.view(original.id)?.bodyMd, "A")
    await resaved.promise
    await store.flush(original.id)
    assert.deepEqual(calls.map(({ body }) => [body.bodyMd, body.expectedRevision]), [["B", 1], ["A", 2]])
    assert.equal(store.server.get(original.id)?.bodyMd, "A")
    assert.equal(store.state(original.id), "saved")
  })

  for (const reason of ["404", "列表消失"]) {
    it(reason + " 后刷新仍能找到本机副本，并可另存为新草稿", async (t) => {
      const original = draft({ projectId: "p" })
      const { store, storage } = harness(t, { respond: () => new Missing() })
      store.merge([original])
      const before = store.getVersion()
      store.edit(original.id, { bodyMd: "待恢复正文" })
      if (reason === "404") await store.flush(original.id)
      else store.merge([])
      store.merge([original], before)
      assert.equal(store.state(original.id), "missing")
      assert.equal(store.list()[0].bodyMd, "待恢复正文")
      store.dispose()

      const post = Promise.withResolvers<MdDraft>()
      const fresh = harness(t, { storage, respond: ({ method, body }) => method === "POST"
        ? post.promise : draft({ ...body, id: "new", revision: 2 }) })
      fresh.store.merge([])
      assert.equal(fresh.store.state(original.id), "missing")
      assert.deepEqual(fresh.store.list().filter((d) => d.projectId === "p").map((d) => d.id), [original.id])
      fresh.store.flushOnHide()
      await fresh.store.flush(original.id)
      assert.deepEqual([fresh.kept.length, fresh.calls.length], [0, 0])
      const recovery = fresh.store.recover(original.id, "p")
      fresh.store.edit(original.id, { bodyMd: "另存期间继续写" })
      post.resolve(draft({ id: "new", projectId: "p", bodyMd: "待恢复正文" }))
      const newId = await recovery
      await fresh.store.flush(newId)
      assert.deepEqual(fresh.calls.map((c) => [c.method, c.body.bodyMd]), [
        ["POST", "待恢复正文"], ["PATCH", "另存期间继续写"],
      ])
      assert.deepEqual(fresh.store.list().map((d) => [d.id, d.bodyMd]), [["new", "另存期间继续写"]])
      assert.deepEqual(storage.read(), {})
    })
  }

  it("改归属收到 404 时，只有原稿也已被移除才显示恢复操作", async (t) => {
    for (const exists of [false, true]) {
      const original = draft()
      const { store } = harness(t, { respond: ({ method }) =>
        method === "PATCH" ? new Missing() : exists ? [original] : [] })
      store.merge([original])
      store.edit(original.id, { bodyMd: "仍在本机" })
      await assert.rejects(store.patch(original.id, { projectId: "p" }), Missing)
      assert.equal(store.state(original.id), exists ? "dirty" : "missing")
      assert.equal(store.view(original.id)?.bodyMd, "仍在本机")
    }
  })

  it("删除与在途归属/正文 PATCH 串行排队，且旧 GET 不能复活草稿或缓存", async (t) => {
    const get = Promise.withResolvers<MdDraft[]>()
    const patch = Promise.withResolvers<MdDraft>()
    const { store, calls, cached, storage } = harness(t, { respond: ({ method }) => {
      if (method === "GET") return get.promise
      if (method === "PATCH") return patch.promise
      return {}
    } })
    const original = draft()
    store.merge([original])
    store.replace(original)
    const reading = store.fetchList(new AbortController().signal)
    const moving = store.patch(original.id, { projectId: "p" })
    store.edit(original.id, { bodyMd: "排队输入" })
    const queued = store.flush(original.id)
    const removing = store.remove(original.id)
    await Promise.resolve()
    assert.deepEqual(calls.map((c) => c.method), ["GET", "PATCH"])
    patch.resolve(draft({ projectId: "p" }))
    await Promise.all([moving, queued, removing])
    assert.deepEqual([...cached.values()], [])
    get.resolve([original])
    assert.deepEqual(await reading, [])
    assert.deepEqual(calls.map((c) => c.method), ["GET", "PATCH", "DELETE"])
    assert.deepEqual([store.list(), [...cached.values()], storage.read()], [[], [], {}])

    const bodyPatch = Promise.withResolvers<MdDraft>()
    const bodyCase = harness(t, { respond: ({ method }) =>
      method === "PATCH" ? bodyPatch.promise : {} })
    const second = draft({ id: "draft_2" })
    bodyCase.store.merge([second])
    bodyCase.store.replace(second)
    bodyCase.store.edit(second.id, { bodyMd: "在途正文" })
    const saving = bodyCase.store.flush(second.id)
    const removingSecond = bodyCase.store.remove(second.id)
    await Promise.resolve()
    assert.deepEqual(bodyCase.calls.map((c) => c.method), ["PATCH"])
    bodyPatch.resolve(draft({ id: "draft_2", bodyMd: "在途正文", revision: 2 }))
    await Promise.all([saving, removingSecond])
    assert.deepEqual(bodyCase.calls.map((c) => c.method), ["PATCH", "DELETE"])
    assert.deepEqual([bodyCase.store.list(), [...bodyCase.cached.values()], bodyCase.storage.read()], [[], [], {}])
  })

  it("每次输入立刻写入本地，提交带基准版本，成功后回收本地副本", async (t) => {
    const { store, calls, saved, storage } = harness(t)
    store.merge([draft()])
    store.edit("draft_1", { bodyMd: "第一句" })
    assert.equal(storage.read().draft_1.bodyMd, "第一句")
    assert.equal(storage.read().draft_1.baseRevision, 1)
    assert.equal(calls.length, 0, "防抖期内不发请求")
    assert.equal(store.state("draft_1"), "dirty")
    await store.flush("draft_1")
    assert.deepEqual(calls, [
      {
        path: "/drafts/draft_1",
        method: "PATCH",
        body: { title: "下周选题", bodyMd: "第一句", expectedRevision: 1 },
      },
    ])
    assert.equal(store.state("draft_1"), "saved")
    assert.deepEqual(storage.read(), {})
    assert.equal(saved[0].revision, 2)
    assert.equal(store.view("draft_1")?.bodyMd, "第一句")
  })

  it("刷新后本地有改动且基准版本与服务器一致：显示本地内容并覆盖提交", async (t) => {
    const storage = memory({ draft_1: entry({ baseRevision: 3 }) })
    const { store, calls } = harness(t, { storage })
    store.merge([draft({ revision: 3 })])
    assert.equal(store.view("draft_1")?.bodyMd, "本机正文")
    assert.equal(store.state("draft_1"), "dirty")
    await store.flush("draft_1")
    assert.equal(calls.length, 1)
    assert.equal(calls[0].body.expectedRevision, 3)
    assert.equal(calls[0].body.bodyMd, "本机正文")
    assert.equal(store.state("draft_1"), "saved")
  })

  it("基准版本落后时进入冲突且不自动提交；用本机覆盖时改用服务器版本号", async (t) => {
    const storage = memory({ draft_1: entry({ baseRevision: 2 }) })
    const { store, calls } = harness(t, { storage })
    store.merge([draft({ revision: 4, bodyMd: "别处的更新" })])
    assert.equal(store.state("draft_1"), "conflict")
    assert.equal(store.view("draft_1")?.bodyMd, "本机正文")
    store.edit("draft_1", { bodyMd: "本机正文，继续写" })
    await store.flush("draft_1")
    assert.equal(calls.length, 0, "冲突态不提交")
    await store.resolve("draft_1", "local")
    assert.equal(calls.length, 1)
    assert.equal(calls[0].body.expectedRevision, 4)
    assert.equal(calls[0].body.bodyMd, "本机正文，继续写")
    assert.equal(store.state("draft_1"), "saved")
  })

  it("载入服务器版本会丢弃本机副本", async (t) => {
    const storage = memory({ draft_1: entry({ baseRevision: 2 }) })
    const { store, calls } = harness(t, { storage })
    store.merge([draft({ revision: 4, bodyMd: "别处的更新" })])
    await store.resolve("draft_1", "server")
    assert.equal(store.view("draft_1")?.bodyMd, "别处的更新")
    assert.deepEqual(storage.read(), {})
    assert.equal(calls.length, 0)
  })

  it("本机内容已与服务器一致时直接视为已同步", (t) => {
    const storage = memory({
      draft_1: entry({ baseRevision: 1, bodyMd: "已经保存过" }),
    })
    const { store, calls } = harness(t, { storage })
    store.merge([draft({ revision: 2, bodyMd: "已经保存过" })])
    assert.equal(store.state("draft_1"), "saved")
    assert.deepEqual(storage.read(), {})
    assert.equal(calls.length, 0)
  })

  it("提交返回 409 时保留本机内容并标记冲突；若服务器内容相同则视为已保存", async (t) => {
    let current: MdDraft | undefined
    const { store, storage } = harness(t, {
      respond: () => new Conflict(current),
    })
    store.merge([draft()])
    store.edit("draft_1", { bodyMd: "我的版本" })
    await store.flush("draft_1")
    assert.equal(store.state("draft_1"), "conflict")
    assert.equal(storage.read().draft_1.bodyMd, "我的版本")

    const second = harness(t, { respond: () => new Conflict(current) })
    second.store.merge([draft()])
    second.store.edit("draft_1", { bodyMd: "保活已送达" })
    current = draft({ revision: 2, bodyMd: "保活已送达" })
    await second.store.flush("draft_1")
    assert.equal(second.store.state("draft_1"), "saved")
    assert.equal(second.store.server.get("draft_1")?.revision, 2)
  })

  it("断网时提交保留本机副本，标记离线", async (t) => {
    const { store, storage } = harness(t, { respond: () => new Offline() })
    store.merge([draft()])
    store.edit("draft_1", { title: "改个标题" })
    await store.flush("draft_1")
    assert.equal(store.state("draft_1"), "offline")
    assert.equal(storage.read().draft_1.title, "改个标题")
  })

  it("重新联网先对版本，再补存已有草稿并保留远端有变化的冲突稿", async (t) => {
    let online = false
    const original = draft(), other = draft({ id: "moved" })
    const { store, calls } = harness(t, { respond: ({ method, body }) => {
      if (!online) return new Offline()
      if (method === "GET") return [original, { ...other, bodyMd: "远端也修改", revision: 2 }]
      return { ...original, ...body, revision: 2 }
    } })
    store.merge([original, other])
    for (const d of [original, other]) {
      store.edit(d.id, { bodyMd: "本机修改" })
      await store.flush(d.id)
      assert.equal(store.state(d.id), "offline")
    }
    online = true
    await store.fetchList()
    await store.syncOffline()
    assert.deepEqual(calls.slice(2).map((c) => [c.method, c.path]), [
      ["GET", "/drafts?status=all"], ["PATCH", "/drafts/" + original.id],
    ])
    assert.equal(store.server.get(original.id)?.bodyMd, "本机修改")
    assert.equal(store.state(other.id), "conflict")
    assert.equal(store.view(other.id)?.bodyMd, "本机修改")
  })

  it("离线新建使用 local_ 临时 id，恢复联网后提交并替换为服务器 id", async (t) => {
    let online = false
    const { store, calls, storage } = harness(t, {
      respond: (c) =>
        online
          ? draft({ id: "draft_9", title: c.body.title, bodyMd: c.body.bodyMd })
          : new Offline(),
    })
    store.merge([])
    const id = await store.create(null)
    assert.equal(id, "local_1")
    assert.equal(store.list()[0].id, "local_1")
    store.edit(id, { bodyMd: "离线时写下" })
    assert.equal(storage.read().local_1.bodyMd, "离线时写下")
    online = true
    await store.syncOffline()
    assert.equal(calls.at(-1)?.method, "POST")
    assert.deepEqual(calls.at(-1)?.body, {
      title: "未命名草稿",
      bodyMd: "离线时写下",
      projectId: null,
    })
    assert.equal(store.canonical("local_1"), "draft_9")
    assert.deepEqual(storage.read(), {})
    assert.deepEqual(
      store.list().map((d) => d.id),
      ["draft_9"],
    )
  })

  it("离线稿上传途中删除，清理新旧 ID、缓存和本机副本", async (t) => {
    const post = Promise.withResolvers<MdDraft>()
    const storage = memory({ local_1: entry({}) })
    const { store, calls, cached } = harness(t, { storage, respond: ({ method }) =>
      method === "POST" ? post.promise : {} })
    const uploading = store.syncOffline()
    const removing = store.remove("local_1")
    post.resolve(draft({ id: "uploaded" }))
    await Promise.all([uploading, removing])
    assert.deepEqual(calls.map((c) => [c.method, c.path]), [["POST", "/drafts"], ["DELETE", "/drafts/uploaded"]])
    assert.equal(store.canonical("local_1"), "local_1")
    assert.deepEqual([store.list(), [...cached.values()], storage.read()], [[], [], {}])
  })

  it("页面隐藏时用 keepalive 提交未同步内容，冲突草稿不提交", (t) => {
    const storage = memory({
      draft_1: entry({ baseRevision: 1, bodyMd: "还没同步" }),
      draft_2: entry({ baseRevision: 1 }),
    })
    const { store, kept } = harness(t, { storage })
    store.merge([draft(), draft({ id: "draft_2", revision: 5 })])
    store.flushOnHide()
    assert.deepEqual(kept, [
      {
        path: "/drafts/draft_1",
        method: "PATCH",
        body: { title: "下周选题", bodyMd: "还没同步", expectedRevision: 1 },
      },
    ])
  })

  it("保存后收到较旧的列表不会回退版本，也不会误判冲突", async (t) => {
    const { store, calls } = harness(t)
    store.merge([draft()])
    store.edit("draft_1", { bodyMd: "第一版" })
    await store.flush("draft_1")
    store.merge([draft({ revision: 1 })])
    assert.equal(store.server.get("draft_1")?.revision, 2)
    store.edit("draft_1", { bodyMd: "第二版" })
    assert.equal(store.state("draft_1"), "dirty")
    await store.flush("draft_1")
    assert.equal(calls.at(-1)?.body.expectedRevision, 2)
    assert.equal(store.state("draft_1"), "saved")
  })

  it("本机服务恢复后，merge() 自动上传已缓存的 local_ 草稿", async (t) => {
    const storage = memory({
      local_1: entry({
        title: "离线笔记",
        bodyMd: "服务重启后再同步",
        baseRevision: 0,
      }),
    })
    const { store, calls } = harness(t, {
      storage,
      respond: (c) =>
        draft({ id: "draft_10", title: c.body.title, bodyMd: c.body.bodyMd }),
    })
    store.merge([])
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(calls.length, 1)
    assert.equal(calls[0].method, "POST")
    assert.equal(calls[0].body.bodyMd, "服务重启后再同步")
    assert.equal(store.canonical("local_1"), "draft_10")
    assert.equal(store.state("draft_10"), "saved")
    assert.deepEqual(storage.read(), {})
  })

  it("local_ 草稿并发上传只发一次 POST，且上传期间的新输入会迁移到新 id 继续同步", async (t) => {
    let release!: () => void
    const calls: { path: string; method: string; body: any }[] = []
    const storage = memory({
      local_1: entry({
        title: "初始标题",
        bodyMd: "第一段",
        baseRevision: 0,
      }),
    })
    const store = new ScratchpadStore({
      delay: 5000,
      storage,
      isConflict: () => false,
      isMissing: () => false,
      isOffline: () => false,
      request: async (path, method, body) => {
        calls.push({ path, method, body })
        if (method === "POST") {
          await new Promise<void>((r) => {
            release = r
          })
          return draft({
            id: "draft_11",
            title: body.title,
            bodyMd: body.bodyMd,
            revision: 1,
          }) as any
        }
        return draft({
          id: "draft_11",
          title: body.title,
          bodyMd: body.bodyMd,
          revision: body.expectedRevision + 1,
        }) as any
      },
    })
    t.after(() => store.dispose())
    const p1 = store.syncOffline()
    const p2 = store.syncOffline()
    store.edit("local_1", { bodyMd: "第一段\n上传期间补写" })
    release()
    await Promise.all([p1, p2])
    assert.equal(calls.filter((c) => c.method === "POST").length, 1)
    assert.equal(store.canonical("local_1"), "draft_11")
    assert.equal(store.state("draft_11"), "dirty")
    assert.equal(store.view("draft_11")?.bodyMd, "第一段\n上传期间补写")
    await store.flush("draft_11")
    assert.equal(calls.at(-1)?.method, "PATCH")
    assert.equal(calls.at(-1)?.path, "/drafts/draft_11")
    assert.equal(calls.at(-1)?.body.expectedRevision, 1)
    assert.equal(calls.at(-1)?.body.bodyMd, "第一段\n上传期间补写")
    assert.equal(store.state("draft_11"), "saved")
  })

  it("B 页清掉共享记录后，A 页点击恢复仍能取回内存里的未同步正文", async (t) => {
    const storage = memory()
    const base = draft({ id: "d1", projectId: "p", title: "原稿", bodyMd: "旧内容" })
    const blank = draft({ id: "d2", projectId: "p", title: "未命名草稿", bodyMd: "" })
    const converted = { ...base, bodyMd: "B 修改后的内容", revision: 2, status: "converted" as const }
    const a = harness(t, { storage, respond: () => base })
    const b = harness(t, { storage, respond: () => blank })
    a.store.merge([base])
    b.store.merge([base])
    a.store.edit("d1", { bodyMd: "A 未同步的正文" })
    b.store.edit("d1", { bodyMd: "B 修改后的内容" })
    await b.store.finishConversion(converted, { ...base, bodyMd: "B 修改后的内容" })
    a.store.merge([converted, blank])
    a.store.storageChanged("remy.scratchpad.entry.d1")
    const rec = a.store.recoveryFor("p")
    assert.equal(rec?.id, "d1")
    a.store.finishRecovery(rec!, blank)
    assert.equal(a.store.view("d2")?.bodyMd, "A 未同步的正文")
  })

  it("离线稿首次 POST 落库但回包丢失，第二页重传通过服务端核对去重不建重复稿", async (t) => {
    const storage = memory({
      local_dup: entry({
        title: "离线笔记",
        bodyMd: "只应建一份",
        projectId: "p",
        baseRevision: 0,
      }),
    })
    const created: MdDraft[] = []
    let posts = 0
    const makeStore = (dropFirstPost: boolean) => {
      const store = new ScratchpadStore({
        delay: 5000,
        storage,
        isConflict: () => false,
        isMissing: () => false,
        isOffline: (e) => e instanceof Error && e.message === "lost",
        request: async (path, method, body: any) => {
          if (method === "GET") return [...created] as any
          posts++
          const next = draft({
            id: "draft_created_" + posts,
            projectId: body.projectId,
            title: body.title,
            bodyMd: body.bodyMd,
            revision: 1,
          })
          created.push(next)
          if (dropFirstPost && posts === 1) throw new Error("lost")
          return next as any
        },
      })
      t.after(() => store.dispose())
      return store
    }
    const a = makeStore(true)
    const b = makeStore(false)
    await a.syncOffline()
    assert.equal(posts, 1)
    assert.equal(created.length, 1)
    await b.syncOffline()
    assert.equal(posts, 1)
    assert.equal(created.length, 1)
    assert.equal(b.canonical("local_dup"), "draft_created_1")
    assert.equal(b.state("draft_created_1"), "saved")
  })
})
