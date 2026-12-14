import { useEffect, useSyncExternalStore } from "react"
import type { MdDraft } from "@remy/shared"
import { useQuery } from "@tanstack/react-query"
import { ApiFailure, api, client } from "@/lib/api"
import { DRAFTS_PATH, ScratchpadStore } from "./scratchpad-store"

let instance: ScratchpadStore | null = null

export function getScratchpad() {
  instance ??= new ScratchpadStore({
    request: api,
    storage: localStorage,
    isConflict: (e) =>
      e instanceof ApiFailure && e.code === "revision_conflict",
    conflictDraft: (e) =>
      e instanceof ApiFailure ? (e.details as MdDraft | undefined) : undefined,
    isMissing: (e) => e instanceof ApiFailure && e.status === 404,
    isOffline: () => !navigator.onLine,
    keepalive: (path, body) =>
      void fetch("/api" + path, {
        method: "PATCH",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).catch(() => {}),
    onRemoved: (id) => client.setQueryData<MdDraft[]>([DRAFTS_PATH], (old) => old?.filter((d) => d.id !== id)),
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
  const q = useQuery({
    queryKey: [DRAFTS_PATH],
    queryFn: ({ signal }) => store.fetchList(signal),
  })
  const { refetch } = q
  useEffect(() => {
    const hide = () => store.flushOnHide()
    const visibility = () => {
      if (document.visibilityState === "hidden") hide()
    }
    const online = async () => {
      if ((await refetch()).isSuccess) await store.syncOffline()
    }
    const storage = (event: StorageEvent) => {
      if (store.storageChanged(event.key) && navigator.onLine) void refetch()
    }
    window.addEventListener("storage", storage)
    window.addEventListener("pagehide", hide)
    document.addEventListener("visibilitychange", visibility)
    window.addEventListener("online", online)
    return () => {
      window.removeEventListener("storage", storage)
      window.removeEventListener("pagehide", hide)
      document.removeEventListener("visibilitychange", visibility)
      window.removeEventListener("online", online)
    }
  }, [store, refetch])
  return q
}
