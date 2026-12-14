import type { T3Link } from "@remy/shared"

type Runtime = Pick<T3Link, "syncState" | "pendingRequestCount" | "runStatusRaw">

export function t3Status(link: Runtime) {
  if (link.syncState === "dispatching") return "派发中"
  if (link.syncState === "error") return "派发未确认"
  if (link.syncState === "stale") return "同步中断"
  if (link.syncState === "stage_pending") return "阶段待同步"
  if ((link.pendingRequestCount ?? 0) > 0) return "等你确认"
  return runStatus(link.runStatusRaw) ?? "状态未知"
}

export function runStatus(raw: Runtime["runStatusRaw"]) {
  switch (raw) {
    case "preparing":
    case "starting":
      return "正在启动"
    case "queued":
      return "排队中"
    case "waiting":
      return "T3 等待中"
    case "running":
    case "active":
      return "运行中"
    case "completed":
    case "idle":
      return "空闲"
    case "error":
    case "failed":
      return "失败"
    case "cancelled":
    case "canceled":
    case "interrupted":
    case "rolled_back":
    case "stopped":
      return "已中断"
    default:
      return null
  }
}
