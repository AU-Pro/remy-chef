import { QueryClient, useQuery } from "@tanstack/react-query"
import { toast } from "sonner"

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
export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const res = await fetch("/api" + path, {
    method,
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok)
    throw new ApiFailure(
      res.status,
      data.error.code,
      data.error.message,
      data.error.details,
    )
  return data
}
export const refresh = () => client.invalidateQueries()
export function useResource<T>(path: string, { enabled = true } = {}) {
  return useQuery({ enabled, queryKey: [path], queryFn: () => api<T>(path) })
}
export async function write<T>(path: string, method: string, data?: unknown) {
  const result = await api<T>(path, method, data)
  await refresh()
  return result
}
export async function act(fn: () => Promise<unknown>) {
  try {
    await fn()
  } catch (e) {
    toast.error(e instanceof Error ? e.message : "操作失败，请重试")
    await refresh()
  }
}
