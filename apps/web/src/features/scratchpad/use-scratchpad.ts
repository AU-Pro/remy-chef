import { useEffect, useSyncExternalStore } from "react"
import type { MdDraft } from "@remy/shared"
import { ApiFailure, api, client, useResource } from "@/lib/api"
import { ScratchpadStore } from "./scratchpad-store"

export const DRAFTS_PATH = "/drafts?status=all"
let instance: ScratchpadStore | null = null

export function getScratchpad() {
  instance ??= new ScratchpadStore({
    request: api,
    storage: localStorage,
    isConflict: (e) =>
      e instanceof ApiFailure && e.code === "revision_conflict",
    conflictDraft: (e) =>
      e instanceof ApiFailure ? (e.details as MdDraft | undefined) : undefined,
    isOffline: (e) => e instanceof TypeError || !navigator.onLine,
    keepalive: (path, body) =>
      void fetch("/api" + path, {
        method: "PATCH",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).catch(() => {}),
    onSaved: (d) =>
      client.setQueryData<MdDraft[]>([DRAFTS_PATH], (old) =>
        old
          ? old.some((x) => x.id === d.id)
            ? old.map((x) => (x.id === d.id ? d : x))
            : [d, ...old]
          : old,
      ),
  })
  return instance
}

export function useScratchpad() {
  const store = getScratchpad()
  useSyncExternalStore(store.subscribe, store.getVersion)
  return store
}

/** Mounted once by the shell: keeps the store merged with the server list and flushes on page hide. */
export function useDraftSync() {
  const store = getScratchpad()
  const q = useResource<MdDraft[]>(DRAFTS_PATH)
  useEffect(() => {
    if (q.data) store.merge(q.data)
  }, [q.data, store])
  useEffect(() => {
    const hide = () => store.flushOnHide()
    const visibility = () => {
      if (document.visibilityState === "hidden") hide()
    }
    const online = () => void store.syncOffline()
    window.addEventListener("pagehide", hide)
    document.addEventListener("visibilitychange", visibility)
    window.addEventListener("online", online)
    return () => {
      window.removeEventListener("pagehide", hide)
      document.removeEventListener("visibilitychange", visibility)
      window.removeEventListener("online", online)
    }
  }, [store])
  return q
}
