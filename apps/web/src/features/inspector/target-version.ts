import { useEffect } from "react"
import { toast } from "sonner"
import type { Detail, WorkNode } from "@remy/shared"
import { api, write } from "@/lib/api"

// Keep failed edits available when a user reopens the properties popup.
export const versionEdits = new Map<string, { value: string; saved: string; historyScope?: string; pending?: Promise<void> }>()
export const versionKey = (id: string) => "remy.target-version." + id

function clearStoredVersion(id: string, saved: string) {
  const key = versionKey(id)
  if (localStorage.getItem(key)?.trim() === saved) localStorage.removeItem(key)
}

export async function flushVersion(id: string) {
  let edit = versionEdits.get(id)
  if (!edit) {
    // A card can be opened directly after reloading, before its inspector mounts.
    const stored = localStorage.getItem(versionKey(id))
    if (stored === null) return
    const { node } = await api<Detail>("/nodes/" + id)
    edit = { value: stored, saved: node.targetVersion ?? "" }
    versionEdits.set(id, edit)
  }
  if (edit.pending) return edit.pending
  edit.pending = (async () => {
    while (edit.saved !== edit.value.trim()) {
      const sent = edit.value.trim()
      await write("/nodes/" + id, "PATCH", { targetVersion: sent || null }, edit.historyScope)
      edit.saved = sent
    }
    clearStoredVersion(id, edit.saved)
    versionEdits.delete(id)
  })().finally(() => {
    edit.pending = undefined
  })
  return edit.pending
}

export function saveVersion(id: string) {
  void flushVersion(id).catch((error) => toast.error(error.message))
}

export function useVersionRecovery(id: string, serverValue: WorkNode["targetVersion"]) {
  useEffect(() => {
    const stored = localStorage.getItem(versionKey(id))
    if (stored === null) return
    if (!versionEdits.has(id)) versionEdits.set(id, { value: stored, saved: serverValue ?? "" })
    saveVersion(id)
  }, [id, serverValue])
  useEffect(() => {
    const hide = () => {
      const edit = versionEdits.get(id)
      if (!edit) return
      const sent = edit.value.trim()
      void api("/nodes/" + id, "PATCH", { targetVersion: sent || null }, { keepalive: true })
        .then(() => { if (!edit.pending) clearStoredVersion(id, sent) })
        .catch(() => { /* The stored edit will be retried when the detail reopens. */ })
    }
    window.addEventListener("pagehide", hide)
    return () => window.removeEventListener("pagehide", hide)
  }, [id])
}
