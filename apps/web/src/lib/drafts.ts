import type { WorkNode } from "@remy/shared"
import { toast } from "sonner"
import { ApiFailure, write } from "./api"
import { currentScope } from "./history"
export type Body = { title: string; bodyMd: string }
type Draft = {
  value: Body
  base: Body
  revision: number
  conflict: boolean
  scope: string
  pending?: Promise<void>
  closed?: boolean
}
type Save = (id: string, body: Body, revision: number, scope: string) => Promise<WorkNode>
export class Drafts {
  entries = new Map<string, Draft>()
  constructor(
    private save: Save,
    private changed: () => void,
    private failed: (error: unknown, id: string) => void,
  ) {}
  read(n: WorkNode): Draft {
    const d = this.entries.get(n.id)
    if (
      d &&
      (d.pending ||
        d.conflict ||
        d.value !== d.base ||
        d.revision === n.bodyRevision)
    )
      return d
    return this.fresh(n)
  }
  private fresh(n: WorkNode): Draft {
    const value = { title: n.title, bodyMd: n.bodyMd }
    return { value, base: value, revision: n.bodyRevision, conflict: false, scope: currentScope }
  }
  receive(n: WorkNode, draft = this.read(n)) {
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
  edit(n: WorkNode, change: Partial<Body>, source?: Draft) {
    const d = this.receive(n, source)
    d.scope = currentScope
    d.value = { ...d.value, ...change }
    this.changed()
  }
  async flush(id: string) {
    const d = this.entries.get(id)
    if (!d || d.conflict || d.value === d.base || !d.value.title.trim()) return
    if (d.pending) return d.pending
    d.pending = (async () => {
      while (
        this.entries.get(id) === d &&
        d.value !== d.base &&
        !d.conflict &&
        d.value.title.trim()
      ) {
        const value = d.value
        try {
          const n = await this.save(id, value, d.revision, d.scope)
          d.revision = n.bodyRevision
          d.base = value
        } catch (e) {
          d.conflict = e instanceof ApiFailure && e.code === "revision_conflict"
          this.failed(e, id)
          break
        }
      }
    })()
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
