import type { T3Link, TaskAttention, WorkNode } from "@remy/shared"
import { rows, type DB } from "../db"
import { t3Status } from "./t3-status"

type Card = Pick<WorkNode, "id" | "nodeKind" | "status" | "stage" | "lastProgressAt">
type Link = Pick<T3Link,
  "pendingRequestCount" | "syncState" | "runStatusRaw" | "t3ThreadId" | "lastError" | "deepLink"
> & { taskNodeId: string; kind: "main" | "batch"; active: number }
type Signal = {
  attention: TaskAttention
  status: string | null
  deepLink: string | null
  rank: number
}

const runningStates = new Set(["running", "active", "starting", "preparing", "queued"])
const abnormalStates = new Set(["error", "failed", "cancelled", "canceled", "interrupted", "rolled_back", "stopped"])

export function taskSignals(db: DB, cards: Card[], clock = Date.now()) {
  const signals = new Map<string, Signal>()
  for (const card of cards) {
    if (card.nodeKind !== "task") continue
    signals.set(card.id, {
      attention: {
        needsMe: card.stage === "human_accept",
        running: false,
        abnormal: false,
        pendingRequestCount: 0,
        stagePending: false,
        dispatchFailed: false,
        mainDispatched: false,
        stalledDays: Math.max(0, Math.floor((clock - Date.parse(card.lastProgressAt)) / 86_400_000)),
      },
      status: null,
      deepLink: null,
      rank: Infinity,
    })
  }
  if (!signals.size) return signals

  // A detached link still counts as a past launch. Only active writers contribute live signals.
  const links = rows<Link>(db, `
    SELECT s.task_node_id,s.kind,l.pending_request_count,l.sync_state,l.run_status_raw,
      l.t3_thread_id,l.last_error,l.deep_link,
      (s.cancelled_at IS NULL AND s.handoff_ready_at IS NULL
        AND l.detached_at IS NULL AND l.is_stage_writer=1) AS active
    FROM task_work_streams s JOIN t3_thread_links l ON l.stream_id=s.id
    WHERE s.task_node_id IN (SELECT value FROM json_each(?))
    ORDER BY s.kind='main' DESC,s.position`, JSON.stringify([...signals.keys()]))
  for (const link of links) {
    const signal = signals.get(link.taskNodeId)!
    const { attention } = signal
    if (link.kind === "main") attention.mainDispatched = true
    if (!link.active) continue

    const pending = link.pendingRequestCount ?? 0
    const stagePending = link.syncState === "stage_pending"
    const dispatchFailed = link.syncState === "error" && !link.t3ThreadId
    const actionable = pending > 0 || stagePending || dispatchFailed
    const trusted = link.syncState === "synced" || stagePending
    const running = trusted && runningStates.has(link.runStatusRaw ?? "")
    const abnormal = link.syncState === "stale" || (!dispatchFailed && !!link.lastError)
      || (trusted && abnormalStates.has(link.runStatusRaw ?? ""))
    attention.pendingRequestCount += pending
    attention.stagePending ||= stagePending
    attention.dispatchFailed ||= dispatchFailed
    attention.needsMe ||= actionable
    attention.running ||= running
    attention.abnormal ||= abnormal

    const rank = actionable ? 0 : abnormal ? 1 : running ? 2 : 3
    if (rank < signal.rank) {
      signal.rank = rank
      signal.status = t3Status(link)
      signal.deepLink = link.deepLink
    }
  }
  for (const card of cards) {
    if (card.nodeKind === "task" && card.status === "completed") {
      const { attention } = signals.get(card.id)!
      attention.needsMe = false
      attention.running = false
    }
  }
  return signals
}
