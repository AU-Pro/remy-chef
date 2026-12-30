import { QueryClient, useQuery } from "@tanstack/react-query"
import type { Project } from "@remy/shared"
import { useEffect, useRef } from "react"
import { toast } from "sonner"
import { currentScope, historySession, receiveHistory, trackWrite, type HistoryState } from "./history"

export const client = new QueryClient({
  defaultOptions: {
    queries: { retry: false, networkMode: "always" },
    mutations: { networkMode: "always" },
  },
})
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
  }
}
type ApiOptions = Pick<RequestInit, "keepalive" | "signal" | "cache"> & {
  scope?: string
  onHistory?: (state: HistoryState) => void
}

export function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  { scope = currentScope, onHistory, ...options }: ApiOptions = {},
): Promise<T> {
  const writing = method !== "GET"
  const headers: Record<string, string> = {}
  if (body !== undefined) headers["Content-Type"] = "application/json"
  if (writing) {
    headers["X-Remy-Session"] = historySession
    headers["X-Remy-Scope"] = encodeURIComponent(scope)
  }
  const request = fetch("/api" + path, {
    ...options,
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (res) => {
    const header = res.headers.get("X-Remy-History")
    if (header) {
      const state = receiveHistory(scope, header)
      if (state && res.ok) onHistory?.(state)
    }
    const data = await res.json()
    if (!res.ok)
      throw new ApiFailure(
        res.status,
        data.error.code,
        data.error.message,
        data.error.details,
      )
    return data as T
  })
  return writing ? trackWrite(scope, request) : request
}
export const refresh = () => client.invalidateQueries()
export const refreshWorkbench = () => client.invalidateQueries({
  predicate: ({ queryKey }) =>
    /^\/(board|canvas|cryo|nodes|pipeline|projects|tasks)\b/.test(String(queryKey[0])),
})
export async function refreshProjectLists() {
  await client.invalidateQueries({ queryKey: ["/projects"] })
  // Every global board filter shares the same lane counts. Skip queries for
  // removed projects while their views close.
  const projects = client.getQueryData<Project[]>(["/projects"]) ?? []
  const filters = new Set(["all", "none", ...projects.map((p) => p.id)])
  return client.invalidateQueries({
    predicate: ({ queryKey }) => {
      const path = String(queryKey[0])
      if (path.startsWith("/board?")) {
        const params = new URLSearchParams(path.slice("/board?".length))
        return params.get("track") === "global" && !params.has("requirementId") && filters.has(params.get("filter")!)
      }
      return path === "/projects/archived" || path === "/cryo" ||
        path.startsWith("/drafts?") || path === "/pipeline?space=all"
    },
  })
}
export function useLiveUpdates() {
  const previous = useRef<string | undefined>(undefined)
  const archived = useRef<string | undefined>(undefined)
  const { data } = useQuery({
    queryKey: ["/changes"],
    queryFn: () => api<{ external: number; threads: string | null; cryo: string | null; archived_projects: string }>("/changes"),
    refetchInterval: 3000,
  })
  useEffect(() => {
    if (!data) return
    const { archived_projects, ...updates } = data
    if (archived.current !== undefined && archived.current !== archived_projects) void refreshProjectLists()
    archived.current = archived_projects
    const stamp = JSON.stringify(updates)
    if (previous.current && previous.current !== stamp) void refreshWorkbench()
    previous.current = stamp
  }, [data])
}
export function useResource<T>(path: string, { enabled = true } = {}) {
  return useQuery({ enabled, queryKey: [path], queryFn: () => api<T>(path) })
}
export function write<T>(
  path: string, method: string, data?: unknown, scope = currentScope, onHistory?: ApiOptions["onHistory"],
) {
  return trackWrite(scope, api<T>(path, method, data, { scope, onHistory }).then(async (result) => {
    await refresh()
    return result
  }))
}
// invalidateQueries records refetch errors on the query without rejecting the write.
export function boardRefreshFailed() {
  return client.getQueryCache().findAll({
    type: "active",
    predicate: ({ queryKey, state }) => String(queryKey[0]).startsWith("/board?") && state.status === "error",
  }).length > 0
}
export async function act(fn: () => Promise<unknown>) {
  try {
    await fn()
  } catch (e) {
    toast.error(e instanceof Error ? e.message : "操作失败，请重试")
    await refresh()
  }
}
