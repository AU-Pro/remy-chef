import type { CanvasImage, WorkNode } from "@remy/shared"
import { toast } from "sonner"
import { ApiFailure, write } from "./api"
import { currentScope } from "./history"
export type Body = { title: string; bodyMd: string }
type DraftValue = Body & { images?: CanvasImage[] }
type Draft = {
  snapshot: WorkNode
  projectId: string | null
  value: DraftValue
  base: DraftValue
  revision: number
  conflict: boolean
  failed: boolean
  scope: string
  pending?: Promise<void>
  closed?: boolean
}
type Save = (id: string, body: Body & { imageIds?: string[] }, revision: number, scope: string) => Promise<WorkNode>
export class Drafts {
  entries = new Map<string, Draft>()
  constructor(
    private save: Save,
    private changed: () => void,
    private failed: (error: unknown, id: string) => void,
  ) {}
  read(n: WorkNode): Draft {
    const d = this.entries.get(n.id)
    if (!d) return this.fresh(n)
    if (d.pending || d.conflict || d.value !== d.base || d.revision === n.bodyRevision) return d
    // Saving can notify subscribers before React Query renders its refresh.
    // Ignore only the older snapshot already on screen. A new snapshot may
    // legitimately have a lower revision (e.g. after undo).
    if (d.snapshot === n && d.revision > n.bodyRevision) return d
    return this.fresh(n)
  }
  private fresh(n: WorkNode): Draft {
    const value = { title: n.title, bodyMd: n.bodyMd, images: n.images }
    return {
      snapshot: n, projectId: n.projectId, value, base: value, revision: n.bodyRevision,
      conflict: false, failed: false, scope: currentScope,
    }
  }
  receive(n: WorkNode, draft = this.read(n)) {
    draft.snapshot = n
    draft.closed = false
    this.entries.set(n.id, draft)
    return draft
  }
  discardClean(id: string) {
    const d = this.entries.get(id)
    if (d && !d.pending && !d.conflict && d.value === d.base)
      this.entries.delete(id)
  }
  close(id: string) {
    const d = this.entries.get(id)
    if (!d) return
    d.closed = true
    this.discardClean(id)
    void this.flush(id)
  }
  clear() {
    this.entries.clear()
    this.changed()
  }
  async flushProject(projectId: string) {
    for (const [id, draft] of this.entries) {
      if (draft.projectId !== projectId || draft.value === draft.base) continue
      await this.flush(id)
      if (draft.value !== draft.base)
        throw Error("卡片编辑尚未保存，项目尚未删除。请重试或返回卡片检查标题和正文。")
    }
  }
  edit(n: WorkNode, change: Partial<DraftValue>, source?: Draft) {
    const d = this.receive(n, source)
    d.scope = currentScope
    d.failed = false
    d.value = { ...d.value, ...change }
    this.changed()
  }
  async flush(id: string) {
    const d = this.entries.get(id)
    if (!d || d.conflict || d.value === d.base || !d.value.title.trim()) return
    if (d.pending) return d.pending
    d.failed = false
    d.pending = (async () => {
      while (
        this.entries.get(id) === d &&
        d.value !== d.base &&
        !d.conflict &&
        d.value.title.trim()
      ) {
        const value = d.value
        try {
          // Only a selection edit owns the image order. A text-only retry must
          // preserve the server's current associations, even after a conflict.
          const { images, ...text } = value
          const body = images === d.base.images ? text : { ...text, imageIds: images?.map((image) => image.id) }
          const n = await this.save(id, body, d.revision, d.scope)
          d.revision = n.bodyRevision
          d.base = value
        } catch (e) {
          d.conflict = e instanceof ApiFailure && e.code === "revision_conflict"
          d.failed = !d.conflict && d.value !== d.base && !!d.value.title.trim()
          this.failed(e, id)
          break
        }
      }
    })()
    this.changed()
    try {
      await d.pending
    } finally {
      d.pending = undefined
      if (d.closed && this.entries.get(id) === d) this.discardClean(id)
      this.changed()
    }
  }
  async resolve(n: WorkNode, overwrite: boolean) {
    const d = this.entries.get(n.id)!
    if (overwrite) {
      d.revision = n.bodyRevision
      d.conflict = false
      d.failed = false
      await this.flush(n.id)
    } else this.entries.set(n.id, this.fresh(n))
    this.changed()
  }
}

const listeners = new Set<() => void>()
let version = 0
export const draftVersion = () => version
const notify = () => {
  version++
  listeners.forEach((fn) => fn())
}

const composingIds = new Set<string>()
const compositionWaiters = new Map<string, Set<() => void>>()

export function isNodeComposing(id: string) {
  return composingIds.has(id)
}

export function setNodeComposing(id: string, active: boolean) {
  if (active) {
    composingIds.add(id)
    return
  }
  if (!composingIds.delete(id)) return
  const waiters = compositionWaiters.get(id)
  compositionWaiters.delete(id)
  waiters?.forEach((resolve) => resolve())
}

export function whenCompositionEnds(id: string) {
  if (!composingIds.has(id)) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let waiters = compositionWaiters.get(id)
    if (!waiters) compositionWaiters.set(id, waiters = new Set())
    waiters.add(resolve)
  })
}

const flushTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function cancelDraftFlush(id: string) {
  const timer = flushTimers.get(id)
  if (!timer) return
  clearTimeout(timer)
  flushTimers.delete(id)
}

export function scheduleDraftFlush(id: string) {
  cancelDraftFlush(id)
  flushTimers.set(id, setTimeout(() => {
    flushTimers.delete(id)
    void drafts.flush(id)
  }, 800))
}
export const subscribeToDrafts = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
export const drafts = new Drafts(
  (id, body, revision, scope) =>
    write<WorkNode>("/nodes/" + id, "PATCH", {
      ...body,
      expectedBodyRevision: revision,
    }, scope),
  notify,
  (e) => toast.error(e instanceof Error ? e.message : "正文保存失败"),
)
