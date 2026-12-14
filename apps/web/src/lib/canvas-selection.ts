import { useSyncExternalStore } from "react"

const empty: ReadonlySet<string> = new Set()
let snapshot = empty
const listeners = new Set<() => void>()

export function publishCanvasSelection(ids: Iterable<string>) {
  const next = new Set(ids)
  if (next.size !== snapshot.size || [...next].some((id) => !snapshot.has(id))) {
    snapshot = next.size ? next : empty
    for (const listener of listeners) listener()
  }
  return snapshot
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useCanvasSelection() {
  return useSyncExternalStore(subscribe, () => snapshot, () => empty)
}
