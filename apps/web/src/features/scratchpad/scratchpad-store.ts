import type { MdDraft } from "@remy/shared"

export const DRAFTS_PATH = "/drafts?status=all"
export const STORAGE_KEY = "remy.scratchpad.v1"

export type LocalEntry = {
  title: string
  bodyMd: string
  baseRevision: number
  dirty: boolean
  updatedAt: string
  projectId?: string | null
  status?: MdDraft["status"]
  missing?: boolean
  uploadStarted?: boolean
  knownIds?: string[]
  uploadedBody?: { title: string; bodyMd: string }
}
export type SaveState =
  | "missing"
  | "saved"
  | "dirty"
  | "saving"
  | "conflict"
  | "offline"
  | "error"
type KV = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">
const entryPrefix = "remy.scratchpad.entry."
const pagePrefix = "remy.scratchpad.page."
const pendingLocks = new Map<string, Promise<unknown>>()

async function coordinated<T>(key: string, run: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks) return navigator.locks.request(key, run)
  const previous = pendingLocks.get(key)
  const next = previous ? previous.then(run, run) : run()
  pendingLocks.set(key, next)
  return next.finally(() => {
    if (pendingLocks.get(key) === next) pendingLocks.delete(key)
  })
}

type Body = Pick<MdDraft, "title" | "bodyMd">

export type DraftMetadata = Partial<Pick<MdDraft, "projectId" | "pinned">> & {
  status?: "active" | "archived"
}

export interface StoreDeps {
  request: <T>(path: string, method: string, body?: unknown) => Promise<T>
  storage: KV | null
  isConflict: (e: unknown) => boolean
  /** The server's current draft carried by a 409, when available. */
  conflictDraft?: (e: unknown) => MdDraft | undefined
  isMissing: (e: unknown) => boolean
  isOffline: (e: unknown) => boolean
  keepalive?: (path: string, body: unknown) => void
  onSaved?: (draft: MdDraft) => void
  onRemoved?: (id: string) => void
  delay?: number
  now?: () => string
  localId?: () => string
}

export class ScratchpadStore {
  server = new Map<string, MdDraft>()
  local: Record<string, LocalEntry>
  private persisted = new Map<string, string>()
  private pages = new Map<string, string>()
  private creating = new Map<string, Promise<string>>()
  private states = new Map<string, SaveState>()
  private aliases = new Map<string, string>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private inflight = new Map<string, Promise<unknown>>()
  private deleting = new Map<string, number>()
  private listeners = new Set<() => void>()
  private changedAt = new Map<string, number>()
  private listReads = new Set<{ version: number }>()
  private version = 0
  private delay: number
  private now: () => string

  constructor(private deps: StoreDeps) {
    this.delay = deps.delay ?? 600
    this.now = deps.now ?? (() => new Date().toISOString())
    this.local = this.read()
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  getVersion = () => this.version

  private emit() {
    this.version++
    this.listeners.forEach((fn) => fn())
  }
  private read(): Record<string, LocalEntry> {
    const entries: Record<string, LocalEntry> = {}
    const storage = this.deps.storage
    if (!storage) return entries
    try {
      const legacy = JSON.parse(storage.getItem(STORAGE_KEY) ?? "{}")
      for (const [id, entry] of Object.entries(legacy)) {
        if (!storage.getItem(entryPrefix + id)) storage.setItem(entryPrefix + id, JSON.stringify(entry))
      }
      storage.removeItem(STORAGE_KEY)
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)
        if (!key?.startsWith(entryPrefix)) continue
        const id = key.slice(entryPrefix.length)
        const raw = storage.getItem(key)!
        entries[id] = JSON.parse(raw)
        this.persisted.set(id, raw)
      }
    } catch { /* Storage can be unavailable. Server sync still works. */ }
    return entries
  }

  private persist(editedId?: string) {
    const storage = this.deps.storage
    if (!storage) return
    try {
      for (const id of new Set([...this.persisted.keys(), ...Object.keys(this.local)])) {
        const raw = JSON.stringify(this.local[id])
        const previous = this.persisted.get(id)
        if (raw === previous) continue
        const key = entryPrefix + id
        if (raw !== undefined) {
          if (id !== editedId && storage.getItem(key) !== (previous ?? null)) continue
          storage.setItem(key, raw)
          this.persisted.set(id, raw)
        } else {
          // A different tab may already have written a newer body for this draft.
          if (storage.getItem(key) === previous) storage.removeItem(key)
          this.persisted.delete(id)
        }
      }
    } catch { /* Keep the in-memory copy available for server sync. */ }
  }

  private readSharedEntry(id: string) {
    const storage = this.deps.storage
    if (!storage) return
    try {
      const raw = storage.getItem(entryPrefix + id)
      if (raw === (this.persisted.get(id) ?? null)) return
      if (raw === null) {
        this.persisted.delete(id)
        delete this.local[id]
        this.states.delete(id)
      } else {
        this.local[id] = JSON.parse(raw)
        this.persisted.set(id, raw)
      }
    } catch { /* Keep the in-memory copy if storage is unavailable. */ }
  }

  storageChanged(key: string | null) {
    if (key?.startsWith(entryPrefix)) {
      const id = key.slice(entryPrefix.length)
      // Each tab owns its live server-backed editor and recovery buffer; share offline local drafts.
      if (id.startsWith("local_")) {
        this.readSharedEntry(id)
        this.emit()
      }
    }
    if (key?.startsWith(pagePrefix)) {
      this.emit()
      return true
    }
    return false
  }

  private pin(space: string, id: string) {
    this.pages.set(space, id)
    try { this.deps.storage?.setItem(pagePrefix + space, id) } catch { /* private browsing */ }
  }

  private pinnedId(space: string) {
    try {
      return this.deps.storage?.getItem(pagePrefix + space) ?? this.pages.get(space)
    } catch { return this.pages.get(space) }
  }

  activeFor(pid: string | null): MdDraft | null {
    const space = pid ?? "none"
    const fixed = this.pinnedId(space)
    if (fixed?.startsWith("local_")) this.readSharedEntry(fixed)
    if (fixed && !this.server.has(fixed) && !this.local[fixed]) return null
    return this.selectPage(space, fixed)
  }

  private selectPage(space: string, fixed?: string | null) {
    const drafts = this.list().filter((d) => (d.projectId ?? "none") === space)
    const current = drafts.find((d) => d.id === fixed)
    if (current?.status === "active") return current
    if (current?.status === "converted") return null
    const time = (date: string) => Date.parse(date) || 0
    const newest = drafts.filter((d) => d.status === "active").sort((a, b) =>
      time(b.updatedAt) - time(a.updatedAt) || time(b.createdAt) - time(a.createdAt) || b.id.localeCompare(a.id))[0]
    if (newest) this.pin(space, newest.id)
    return newest ?? null
  }

  ensurePage(pid: string | null) {
    const space = pid ?? "none"
    const pending = this.creating.get(space)
    if (pending) return pending
    const active = this.activeFor(pid)
    if (active) return Promise.resolve(active.id)
    const creation = coordinated(pagePrefix + space, async () => {
      const fixed = this.pinnedId(space)
      if (fixed?.startsWith("local_")) this.readSharedEntry(fixed)
      else if (fixed && !this.server.has(fixed) && !this.local[fixed]) {
        try {
          this.record(await this.deps.request<MdDraft>("/drafts/" + fixed, "GET"))
          this.emit()
        } catch (e) {
          if (!this.deps.isMissing(e) && !this.deps.isOffline(e)) throw e
        }
      }
      const page = this.selectPage(space, fixed)
      if (page) return page.id
      const id = await this.create(space === "none" ? null : space)
      this.pin(space, id)
      this.emit()
      return id
    }).finally(() => this.creating.delete(space))
    this.creating.set(space, creation)
    return creation
  }

  async finishConversion(converted: MdDraft, submitted: MdDraft) {
    const entry = this.local[converted.id]
    if (entry && entry.baseRevision === submitted.revision &&
        entry.bodyMd === submitted.bodyMd && entry.title === submitted.title) delete this.local[converted.id]
    const space = submitted.projectId ?? "none"
    if (!this.pinnedId(space)) this.pin(space, submitted.id)
    this.persist()
    this.replace(converted)
    await this.ensurePage(converted.projectId)
  }
  private set(id: string, state: SaveState) {
    this.states.set(id, state)
  }

  async fetchList(signal?: AbortSignal) {
    const read = { version: this.version }
    this.listReads.add(read)
    try {
      const list = await this.deps.request<MdDraft[]>(DRAFTS_PATH, "GET")
      if (!signal?.aborted) this.merge(list, read.version)
      return [...this.server.values()]
    } finally {
      this.listReads.delete(read)
      const oldest = Math.min(...Array.from(this.listReads, (r) => r.version))
      for (const [id, version] of this.changedAt)
        if (version <= oldest) this.changedAt.delete(id)
    }
  }

  /** Reconciles the server list with local edits made before a reload or while offline. */
  merge(list: MdDraft[], requestedAt = this.version) {
    const next = new Map<string, MdDraft>()
    for (const d of list) {
      const known = this.server.get(d.id)
      if ((this.changedAt.get(d.id) ?? -1) > requestedAt) {
        if (known) next.set(d.id, known)
      } else next.set(d.id, known && known.revision > d.revision ? known : d)
    }
    for (const [id, known] of this.server) {
      if (!next.has(id) && (this.changedAt.get(id) ?? -1) > requestedAt)
        next.set(id, known)
    }
    this.server = next
    for (const [id, entry] of Object.entries(this.local)) {
      if (id.startsWith("local_")) {
        if (this.states.get(id) !== "saving") {
          this.set(id, "offline")
          if (!this.timers.has(id)) this.schedule(id, 0)
        }
        continue
      }
      const s = this.server.get(id)
      const state = this.states.get(id)
      if (s?.status === "converted" && entry.dirty && (entry.title !== s.title || entry.bodyMd !== s.bodyMd)) {
        this.set(id, "conflict")
        continue
      }
      if (!s) {
        if (!entry.dirty) delete this.local[id]
        else if (!entry.missing) this.markMissing(id)
        continue
      }
      delete entry.missing
      if (this.inflight.has(id) || state === "conflict") continue
      if (
        !entry.dirty ||
        (entry.title === s.title && entry.bodyMd === s.bodyMd)
      ) {
        delete this.local[id]
        this.set(id, "saved")
      } else if (entry.baseRevision === s.revision) {
        this.set(id, "dirty")
        if (!this.timers.has(id)) this.schedule(id, 0)
      } else this.set(id, "conflict")
    }
    this.persist()
    this.emit()
  }

  canonical(id: string | null) {
    return id ? (this.aliases.get(id) ?? id) : null
  }
  state(id: string): SaveState {
    if (this.local[id]?.missing) return "missing"
    return this.states.get(id) ?? (this.local[id]?.dirty ? "dirty" : "saved")
  }
  view(id: string): Body | null {
    const l = this.local[id]
    if (l) return { title: l.title, bodyMd: l.bodyMd }
    const s = this.server.get(id)
    return s ? { title: s.title, bodyMd: s.bodyMd } : null
  }
  /** Include unsynced copies even when the server no longer has their id. */
  list(): MdDraft[] {
    const items = [...this.server.values()].map((d) =>
      this.local[d.id] ? { ...d, title: this.local[d.id].title,
        updatedAt: Date.parse(this.local[d.id].updatedAt) > (Date.parse(d.updatedAt) || 0) ? this.local[d.id].updatedAt : d.updatedAt } : d,
    )
    for (const [id, l] of Object.entries(this.local))
      if (!this.server.has(id) && l.dirty)
        items.unshift({
          id,
          title: l.title,
          bodyMd: l.bodyMd,
          projectId: l.projectId ?? null,
          projectName: null,
          status: l.status ?? "active",
          revision: 1,
          pinned: false,
          convertedAt: null,
          archivedAt: null,
          links: [],
          createdAt: l.updatedAt,
          updatedAt: l.updatedAt,
        })
    return items
  }
  recoveryFor(projectId: string | null) {
    return [...this.server.values()].find((d) => {
      const entry = this.local[d.id]
      return d.status === "converted" && d.projectId === projectId && entry?.dirty &&
        (entry.bodyMd !== d.bodyMd || entry.title !== d.title)
    })
  }

  finishRecovery(source: MdDraft, destination?: MdDraft) {
    const memory = this.local[source.id]
    if (!memory?.dirty) this.readSharedEntry(source.id)
    const entry = this.local[source.id]
    if (!entry || source.status !== "converted") return
    if (destination) {
      this.edit(destination.id, { title: entry.title, bodyMd: entry.bodyMd })
    }
    delete this.local[source.id]
    this.states.delete(source.id)
    this.persist()
    this.emit()
  }

  unsynced() {
    return Object.values(this.local).some((l) => l.dirty)
  }

  edit(rawId: string, change: Partial<Body>) {
    const id = this.aliases.get(rawId) ?? rawId
    if (this.deleting.has(id)) return
    const prev = this.local[id]
    const s = this.server.get(id)
    if (!prev && !s) return
    const base = prev ?? {
      title: s!.title,
      bodyMd: s!.bodyMd,
      baseRevision: s!.revision,
      projectId: s!.projectId,
      status: s!.status,
    }
    this.local[id] = {
      ...base,
      ...change,
      dirty: true,
      updatedAt: this.now(),
    }
    this.persist(id)
    if (!this.local[id].missing && this.states.get(id) !== "conflict") {
      this.set(id, id.startsWith("local_") ? "offline" : "dirty")
      if (!id.startsWith("local_")) this.schedule(id, this.delay)
    }
    this.emit()
  }

  private schedule(id: string, ms: number) {
    clearTimeout(this.timers.get(id))
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id)
        void this.flush(id)
      }, ms),
    )
  }

  private serial<T>(id: string, run: () => Promise<T>): Promise<T> {
    const previous = this.inflight.get(id)
    const next = previous ? previous.then(run, run) : run()
    this.inflight.set(id, next)
    return next.finally(() => {
      if (this.inflight.get(id) === next) this.inflight.delete(id)
    })
  }

  patch(id: string, metadata: DraftMetadata) {
    return this.serial(id, async () => {
      if (this.deleting.has(id) || !this.server.has(id)) throw Error("草稿已移除")
      try {
        const d = await this.deps.request<MdDraft>("/drafts/" + id, "PATCH", metadata)
        this.replace(d)
        return d
      } catch (error) {
        // A 404 on a move can refer to the project or the draft.
        if (this.deps.isMissing(error) && this.local[id]?.dirty) await this.fetchList()
        throw error
      }
    })
  }

  flush(id: string) {
    return this.serial(id, () => this.saveBody(id))
  }

  private async saveBody(id: string) {
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    const entry = this.local[id]
    if (
      this.deleting.has(id) ||
      !entry?.dirty ||
      entry.missing ||
      this.server.get(id)?.status === "converted" ||
      this.states.get(id) === "conflict"
    )
      return
    if (id.startsWith("local_")) {
      await coordinated(entryPrefix + id, async () => {
        this.readSharedEntry(id)
        if (this.local[id]) await this.upload(id)
        else this.emit()
      })
      return
    }
    if (!entry.title.trim()) return
    const sent: Body = { title: entry.title, bodyMd: entry.bodyMd }
    this.set(id, "saving")
    this.emit()
    try {
      const d = await this.deps.request<MdDraft>("/drafts/" + id, "PATCH", {
        ...sent,
        expectedRevision: entry.baseRevision,
      })
      const cur = this.local[id]
      if (!cur || cur.missing) return
      this.record(d)
      this.deps.onSaved?.(d)
      if (cur.title === sent.title && cur.bodyMd === sent.bodyMd) {
        delete this.local[id]
        this.set(id, "saved")
      } else {
        cur.baseRevision = d.revision
        this.set(id, "dirty")
        if (!this.deleting.has(id)) this.schedule(id, this.delay)
      }
    } catch (e) {
      if (!this.local[id] || this.local[id].missing) return
      if (this.deps.isMissing(e)) {
        this.markMissing(id)
        this.persist()
        this.emit()
        return
      }
      const current = this.deps.isConflict(e)
        ? this.deps.conflictDraft?.(e)
        : undefined
      if (current) this.server.set(id, current)
      const cur = this.local[id]
      if (
        current &&
        cur &&
        cur.title === current.title &&
        cur.bodyMd === current.bodyMd
      ) {
        // An earlier keepalive save already landed with this exact content.
        delete this.local[id]
        this.set(id, "saved")
      } else
        this.set(
          id,
          this.deps.isConflict(e)
            ? "conflict"
            : this.deps.isOffline(e)
              ? "offline"
              : "error",
        )
    }
    this.persist()
    this.emit()
  }

  async create(projectId: string | null, body: Partial<Body> = {}) {
    const fields = { title: "未命名草稿", bodyMd: "", ...body }
    try {
      const d = await this.deps.request<MdDraft>("/drafts", "POST", {
        ...fields,
        projectId,
      })
      this.record(d)
      this.deps.onSaved?.(d)
      this.set(d.id, "saved")
      this.emit()
      return d.id
    } catch (e) {
      if (!this.deps.isOffline(e)) throw e
      const id =
        this.deps.localId?.() ??
        "local_" + crypto.randomUUID()
      this.local[id] = {
        ...fields,
        projectId,
        baseRevision: 0,
        dirty: true,
        updatedAt: this.now(),
      }
      this.set(id, "offline")
      this.persist()
      this.emit()
      return id
    }
  }

  recover(id: string, projectId: string | null) {
    return this.serial(id, async () => {
      if (this.local[id]?.missing) await this.upload(id, projectId)
      return this.canonical(id)!
    })
  }

  /** Create a new server draft and carry any typing during POST over to its new id. */
  private async upload(id: string, projectId = this.local[id]?.projectId ?? null) {
    const l = this.local[id]
    if (!l) return
    const sent: Body = { title: l.title, bodyMd: l.bodyMd }
    const normalizedTitle = sent.title.trim() || "未命名草稿"
    this.set(id, "saving")
    this.emit()
    try {
      let d: MdDraft | undefined
      if (id.startsWith("local_") && l.uploadStarted) {
        const expected = l.uploadedBody ?? { title: normalizedTitle, bodyMd: sent.bodyMd }
        const remote = await this.deps.request<MdDraft[]>(DRAFTS_PATH, "GET")
        if (Array.isArray(remote)) {
          const known = new Set(l.knownIds ?? [])
          d = remote.find(
            (r) =>
              r.status === "active" &&
              r.projectId === projectId &&
              !known.has(r.id) &&
              r.title === expected.title &&
              r.bodyMd === expected.bodyMd,
          )
        }
      }
      if (!d) {
        if (id.startsWith("local_")) {
          l.uploadStarted = true
          l.knownIds ??= [...this.server.values()]
            .filter((s) => s.projectId === projectId)
            .map((s) => s.id)
          l.uploadedBody = { title: normalizedTitle, bodyMd: sent.bodyMd }
          this.persist(id)
        }
        d = await this.deps.request<MdDraft>("/drafts", "POST", {
          title: normalizedTitle,
          bodyMd: sent.bodyMd,
          projectId,
        })
      }
      if (id.startsWith("local_")) this.readSharedEntry(id)
      const cur = this.local[id]
      delete this.local[id]
      this.states.delete(id)
      this.aliases.set(id, d.id)
      const space = projectId ?? "none"
      if (this.pinnedId(space) === id) this.pin(space, d.id)
      this.record(d)
      const curTitle = cur ? (cur.title.trim() || "未命名草稿") : ""
      if (cur && (curTitle !== d.title || cur.bodyMd !== d.bodyMd)) {
        this.local[d.id] = {
          title: cur.title,
          bodyMd: cur.bodyMd,
          baseRevision: d.revision,
          projectId: d.projectId,
          status: d.status,
          dirty: true,
          updatedAt: cur.updatedAt,
        }
        this.set(d.id, "dirty")
        this.schedule(d.id, this.delay)
      } else {
        this.set(d.id, "saved")
      }
      this.deps.onSaved?.(d)
    } catch (e) {
      this.set(id, this.deps.isOffline(e) ? "offline" : "error")
      if (l.missing) {
        this.emit()
        throw e
      }
    }
    this.persist()
    this.emit()
  }

  async syncOffline() {
    for (const [id, entry] of Object.entries(this.local)) {
      if (entry.dirty && (id.startsWith("local_") || this.server.has(id))) await this.flush(id)
    }
  }

  async flushProject(projectId: string) {
    await this.creating.get(projectId)
    const pending = () => Object.keys(this.local).filter((id) => {
      const entry = this.local[id]
      return entry.dirty && (entry.projectId ?? this.server.get(id)?.projectId) === projectId
    })
    for (const id of pending()) await this.flush(id)
    // Autosave reports offline, conflicts and missing titles through store state.
    if (pending().length) throw Error("草稿未能保存，项目尚未删除。请重试，或返回草稿簿检查标题和同步状态。")
  }

  async resolve(id: string, keep: "server" | "local") {
    const s = this.server.get(id)
    if (!s) return
    if (keep === "server") {
      delete this.local[id]
      this.set(id, "saved")
      this.persist()
      this.emit()
      return
    }
    this.local[id] = { ...this.local[id], baseRevision: s.revision }
    this.set(id, "dirty")
    await this.flush(id)
  }

  /** Called on pagehide: send pending edits with keepalive so they survive the unload. */
  flushOnHide() {
    for (const [id, l] of Object.entries(this.local)) {
      if (
        !l.dirty ||
        l.missing ||
        this.server.get(id)?.status === "converted" ||
        id.startsWith("local_") ||
        !l.title.trim() ||
        this.states.get(id) === "conflict" ||
        this.inflight.has(id)
      )
        continue
      clearTimeout(this.timers.get(id))
      this.timers.delete(id)
      this.deps.keepalive?.("/drafts/" + id, {
        title: l.title,
        bodyMd: l.bodyMd,
        expectedRevision: l.baseRevision,
      })
    }
  }

  private markMissing(id: string) {
    this.local[id].missing = true
    this.server.delete(id)
    this.changedAt.set(id, this.version + 1)
    this.deps.onRemoved?.(id)
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
  }

  async remove(id: string): Promise<void> {
    const current = this.aliases.get(id)
    if (current) return this.remove(current)
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    if (id.startsWith("local_") || this.local[id]?.missing) {
      // A pending POST can replace this id while deletion is waiting.
      return this.serial(id, async () => {
        const uploaded = this.aliases.get(id)
        if (uploaded) await this.remove(uploaded)
        else this.forget(id)
      })
    }
    this.deleting.set(id, (this.deleting.get(id) ?? 0) + 1)
    try {
      await this.serial(id, async () => {
        if (!this.server.has(id) && !this.local[id]) return
        try {
          await this.deps.request("/drafts/" + id, "DELETE", {})
        } catch (error) {
          if (!this.deps.isMissing(error)) throw error
        }
        this.forget(id)
      })
    } finally {
      const remaining = (this.deleting.get(id) ?? 1) - 1
      if (remaining > 0) this.deleting.set(id, remaining)
      else this.deleting.delete(id)
    }
  }

  private forget(id: string) {
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    delete this.local[id]
    this.states.delete(id)
    this.server.delete(id)
    for (const [previous, current] of this.aliases) {
      if (current === id) this.aliases.delete(previous)
    }
    this.changedAt.set(id, this.version + 1)
    this.deps.onRemoved?.(id)
    this.persist()
    this.emit()
  }

  private record(d: MdDraft) {
    this.changedAt.set(d.id, this.version + 1)
    this.server.set(d.id, d)
  }

  replace(d: MdDraft) {
    if (!this.server.has(d.id)) return
    this.record(d)
    const local = this.local[d.id]
    if (local) {
      local.projectId = d.projectId
      local.status = d.status
      this.persist()
    }
    this.deps.onSaved?.(d)
    this.emit()
  }

  dispose() {
    this.timers.forEach((t) => clearTimeout(t))
    this.timers.clear()
  }
}
