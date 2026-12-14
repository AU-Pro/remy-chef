import { useSyncExternalStore } from "react"

export type HistoryDirection = "undo" | "redo"
type Entry = { id: string; label: string }
export type HistoryState = {
  undo: Entry | null
  redo: Entry | null
  sequence: number
}

// One session per page. Only the server holds the actual undo/redo records.
export const historySession = crypto.randomUUID()
export let currentScope = "none"
export function setHistoryScope(scope: string) {
  currentScope = scope
}

const states = new Map<string, HistoryState>()
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

export function historyState(scope: string) {
  return states.get(scope)
}

export function receiveHistory(scope: string, header: string) {
  const next: HistoryState = JSON.parse(decodeURIComponent(header))
  const previous = states.get(scope)
  if (previous && next.sequence <= previous.sequence) return
  states.set(scope, next)
  notify()
  return next
}

export function invalidateEntry(scope: string, direction: HistoryDirection, entry: Entry) {
  const state = states.get(scope)
  if (state?.[direction] !== entry) return
  states.set(scope, { ...state, [direction]: null })
  notify()
}

export function resetHistory() {
  states.clear()
  notify()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useHistoryState(scope: string) {
  return useSyncExternalStore(subscribe, () => historyState(scope), () => undefined)
}

// Register queued work when it is scheduled, even if it hasn't reached fetch yet.
const pending = new Map<Promise<unknown>, string>()
export function trackWrite<T>(scope: string, request: Promise<T>) {
  pending.set(request, scope)
  const done = () => pending.delete(request)
  void request.then(done, done)
  return request
}

export async function waitForWrites(scope: string) {
  const writes = [...pending].filter(([, owner]) => owner === scope).map(([request]) => request)
  const results = await Promise.allSettled(writes)
  // A failed save already reports its error. Don't undo the preceding action instead.
  return results.every((result) => result.status === "fulfilled")
}
