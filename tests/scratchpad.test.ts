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
    read: () =>
      JSON.parse(data.get(STORAGE_KEY) ?? "{}") as Record<string, LocalEntry>,
  }
}

type Call = { path: string; method: string; body: any }
function harness(
  t: TestContext,
  {
    storage = memory(),
    respond = (c: Call): unknown =>
      draft({ ...c.body, revision: (c.body.expectedRevision ?? 0) + 1 }),
  }: {
    storage?: ReturnType<typeof memory>
    respond?: (c: Call) => unknown
  } = {},
) {
  const calls: Call[] = []
  const kept: Call[] = []
  const saved: MdDraft[] = []
  const store = new ScratchpadStore({
    storage,
    delay: 60_000,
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
    isOffline: (e) => e instanceof Offline,
    keepalive: (path, body) => void kept.push({ path, method: "PATCH", body }),
    onSaved: (d) => void saved.push(d),
  })
  t.after(() => store.dispose())
  return { store, calls, kept, saved, storage }
}

const entry = (patch: Partial<LocalEntry>): LocalEntry => ({
  title: "下周选题",
  bodyMd: "本机正文",
  baseRevision: 1,
  dirty: true,
  updatedAt: "2026-12-05T02:59:00.000Z",
  ...patch,
})

describe("9 · MD 写入板本地优先存储", () => {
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
})
