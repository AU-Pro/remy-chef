import type { MdDraft } from "@remy/shared"

export const STORAGE_KEY = "remy.scratchpad.v1"

export type LocalEntry = {
  title: string
  bodyMd: string
  baseRevision: number
  dirty: boolean
  updatedAt: string
  projectId?: string | null
}
export type SaveState =
  | "saved"
  | "dirty"
  | "saving"
  | "conflict"
  | "offline"
  | "error"
type KV = Pick<Storage, "getItem" | "setItem">
type Body = Pick<MdDraft, "title" | "bodyMd">

export interface StoreDeps {
  request: <T>(path: string, method: string, body?: unknown) => Promise<T>
  storage: KV | null
  isConflict: (e: unknown) => boolean
  /** The server's current draft carried by a 409, when available. */
  conflictDraft?: (e: unknown) => MdDraft | undefined
  isOffline: (e: unknown) => boolean
  keepalive?: (path: string, body: unknown) => void
  onSaved?: (draft: MdDraft) => void
  delay?: number
  now?: () => string
  localId?: () => string
}

export class ScratchpadStore {
  server = new Map<string, MdDraft>()
  local: Record<string, LocalEntry>
  private states = new Map<string, SaveState>()
  private aliases = new Map<string, string>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private inflight = new Map<string, Promise<unknown>>()
  private listeners = new Set<() => void>()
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
    try {
      const raw = this.deps.storage?.getItem(STORAGE_KEY)
      return raw ? JSON.parse(raw) : {}
    } catch {
      return {}
    }
  }
  private persist() {
    try {
      this.deps.storage?.setItem(STORAGE_KEY, JSON.stringify(this.local))
    } catch {
      // Storage full or blocked: the debounced server sync still runs.
    }
  }
  private set(id: string, state: SaveState) {
    this.states.set(id, state)
  }

  /** Reconciles the server list with local edits made before a reload or while offline. */
  merge(list: MdDraft[]) {
    const next = new Map<string, MdDraft>()
    for (const d of list) {
      const known = this.server.get(d.id)
      next.set(d.id, known && known.revision > d.revision ? known : d)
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
      if (!s) {
        delete this.local[id]
        this.states.delete(id)
      } else if (state === "saving" || state === "conflict") continue
      else if (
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
    return this.states.get(id) ?? (this.local[id]?.dirty ? "dirty" : "saved")
  }
  view(id: string): Body | null {
    const l = this.local[id]
    if (l) return { title: l.title, bodyMd: l.bodyMd }
    const s = this.server.get(id)
    return s ? { title: s.title, bodyMd: s.bodyMd } : null
  }
  /** Server drafts with local titles applied, plus drafts created offline. */
  list(): MdDraft[] {
    const items = [...this.server.values()].map((d) =>
      this.local[d.id] ? { ...d, title: this.local[d.id].title } : d,
    )
    for (const [id, l] of Object.entries(this.local))
      if (id.startsWith("local_"))
        items.unshift({
          id,
          title: l.title,
          bodyMd: l.bodyMd,
          projectId: l.projectId ?? null,
          projectName: null,
          status: "active",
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
  unsynced() {
    return Object.values(this.local).some((l) => l.dirty)
  }

  edit(rawId: string, change: Partial<Body>) {
    const id = this.aliases.get(rawId) ?? rawId
    const prev = this.local[id]
    const s = this.server.get(id)
    if (!prev && !s) return
    const base = prev ?? {
      title: s!.title,
      bodyMd: s!.bodyMd,
      baseRevision: s!.revision,
    }
    this.local[id] = {
      ...base,
      ...change,
      dirty: true,
      updatedAt: this.now(),
    }
    this.persist()
    if (this.states.get(id) !== "conflict") {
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

  async flush(id: string): Promise<void> {
    const running = this.inflight.get(id)
    if (running) await running
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    const entry = this.local[id]
    if (!entry?.dirty || this.states.get(id) === "conflict") return
    if (id.startsWith("local_")) {
      await this.upload(id)
      return
    }
    if (!entry.title.trim()) return
    const sent: Body = { title: entry.title, bodyMd: entry.bodyMd }
    const task = (async () => {
      this.set(id, "saving")
      this.emit()
      try {
        const d = await this.deps.request<MdDraft>("/drafts/" + id, "PATCH", {
          ...sent,
          expectedRevision: entry.baseRevision,
        })
        this.server.set(id, d)
        this.deps.onSaved?.(d)
        const cur = this.local[id]
        if (cur && cur.title === sent.title && cur.bodyMd === sent.bodyMd) {
          delete this.local[id]
          this.set(id, "saved")
        } else if (cur) {
          cur.baseRevision = d.revision
          this.set(id, "dirty")
          this.schedule(id, this.delay)
        }
      } catch (e) {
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
    })()
    this.inflight.set(id, task)
    try {
      await task
    } finally {
      this.inflight.delete(id)
    }
  }

  async create(projectId: string | null, body: Partial<Body> = {}) {
    const fields = { title: "未命名草稿", bodyMd: "", ...body }
    try {
      const d = await this.deps.request<MdDraft>("/drafts", "POST", {
        ...fields,
        projectId,
      })
      this.server.set(d.id, d)
      this.deps.onSaved?.(d)
      this.set(d.id, "saved")
      this.emit()
      return d.id
    } catch (e) {
      if (!this.deps.isOffline(e)) throw e
      const id =
        this.deps.localId?.() ??
        "local_" + this.now().replace(/\D/g, "") + this.version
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

  /** Posts a draft created offline and swaps its temporary id for the server id. */
  private async upload(id: string) {
    const running = this.inflight.get(id)
    if (running) {
      await running
      return
    }
    const l = this.local[id]
    if (!l) return
    const sent: Body = { title: l.title, bodyMd: l.bodyMd }
    const projectId = l.projectId ?? null
    const task = (async () => {
      this.set(id, "saving")
      this.emit()
      try {
        const d = await this.deps.request<MdDraft>("/drafts", "POST", {
          title: sent.title.trim() || "未命名草稿",
          bodyMd: sent.bodyMd,
          projectId,
        })
        const cur = this.local[id]
        delete this.local[id]
        this.states.delete(id)
        this.aliases.set(id, d.id)
        this.server.set(d.id, d)
        if (cur && (cur.title !== sent.title || cur.bodyMd !== sent.bodyMd)) {
          this.local[d.id] = {
            title: cur.title,
            bodyMd: cur.bodyMd,
            baseRevision: d.revision,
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
      }
      this.persist()
      this.emit()
    })()
    this.inflight.set(id, task)
    try {
      await task
    } finally {
      this.inflight.delete(id)
    }
  }

  async syncOffline() {
    for (const id of Object.keys(this.local))
      if (id.startsWith("local_")) await this.flush(id)
  }

  async resolve(id: string, keep: "server" | "local") {
    const s = this.server.get(id)
    if (keep === "server" || !s) {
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
        id.startsWith("local_") ||
        !l.title.trim() ||
        this.states.get(id) === "conflict" ||
        this.states.get(id) === "saving"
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

  forget(id: string) {
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    delete this.local[id]
    this.states.delete(id)
    this.server.delete(id)
    this.persist()
    this.emit()
  }

  replace(d: MdDraft) {
    this.server.set(d.id, d)
    this.emit()
  }

  dispose() {
    this.timers.forEach((t) => clearTimeout(t))
    this.timers.clear()
  }
}
