import { useEffect } from "react"
import { toast } from "sonner"
import type { Detail, WorkNode } from "@remy/shared"
import { api, write } from "@/lib/api"

// Keep failed edits available when a user reopens the properties popup.
export const versionEdits = new Map<string, { value: string; saved: string; historyScope?: string; pending?: Promise<void> }>()
export const versionKey = (id: string) => "remy.target-version." + id

function storedValue(id: string) {
  return localStorage.getItem(versionKey(id))
}

function clearStoredVersion(id: string, saved: string) {
  const key = versionKey(id)
  if (localStorage.getItem(key)?.trim() === saved) localStorage.removeItem(key)
}

function latestDraft(id: string, fallback: string) {
  const edit = versionEdits.get(id)
  if (edit) return edit.value
  return storedValue(id) ?? fallback
}

export async function flushVersion(id: string) {
  let edit = versionEdits.get(id)
  if (!edit) {
    const stored = storedValue(id)
    if (stored === null) return
    const snapshot = stored
    const { node } = await api<Detail>("/nodes/" + id)
    const current = storedValue(id)
    const live = versionEdits.get(id)
    if (current === null) return live?.pending
    if (live?.pending) return live.pending
    const latest = live?.value ?? current
    edit = live ?? { value: latest, saved: node.targetVersion ?? "" }
    edit.value = latest
    if (!live) edit.saved = node.targetVersion ?? ""
    versionEdits.set(id, edit)
  }
  if (edit.pending) return edit.pending
  edit.pending = (async () => {
    while (edit!.saved !== edit!.value.trim()) {
      const sent = edit!.value.trim()
      await write("/nodes/" + id, "PATCH", { targetVersion: sent || null }, edit!.historyScope)
      edit!.saved = sent
      const newest = latestDraft(id, sent)
      if (newest.trim() !== sent) edit!.value = newest
    }
    clearStoredVersion(id, edit!.saved)
    if (edit!.value.trim() === edit!.saved) versionEdits.delete(id)
  })().finally(() => {
    edit!.pending = undefined
  })
  return edit.pending
}

export function saveVersion(id: string) {
  void flushVersion(id).catch((error) => toast.error(error.message))
}

export function useVersionRecovery(id: string, serverValue: WorkNode["targetVersion"]) {
  useEffect(() => {
    const stored = storedValue(id)
    if (stored === null) return
    const snapshot = stored
    let cancelled = false
    void (async () => {
      try {
        if (!versionEdits.has(id)) {
          const { node } = await api<Detail>("/nodes/" + id)
          if (cancelled) return
          const current = storedValue(id)
          const live = versionEdits.get(id)
          if (current === null || current !== snapshot) return
          if (live && live.value !== snapshot) return
          versionEdits.set(id, live ?? { value: snapshot, saved: node.targetVersion ?? serverValue ?? "" })
        }
        if (cancelled) return
        const current = storedValue(id)
        const live = versionEdits.get(id)
        if (current === null) return
        if (live && live.value !== current && current !== snapshot) return
        saveVersion(id)
      } catch (error) {
        if (!cancelled) toast.error(error instanceof Error ? error.message : "无法恢复演进版本")
      }
    })()
    return () => {
      cancelled = true
    }
  }, [id, serverValue])
  useEffect(() => {
    const hide = () => {
      const edit = versionEdits.get(id)
      const stored = storedValue(id)
      if (!edit && stored === null) return
      if (edit?.pending) return
      const sent = (edit?.value ?? stored ?? "").trim()
      void api("/nodes/" + id, "PATCH", { targetVersion: sent || null }, { keepalive: true })
        .then(() => { if (!versionEdits.get(id)?.pending) clearStoredVersion(id, sent) })
        .catch(() => { /* The stored edit will be retried when the detail reopens. */ })
    }
    window.addEventListener("pagehide", hide)
    return () => window.removeEventListener("pagehide", hide)
  }, [id])
}
