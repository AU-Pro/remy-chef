import { z } from "zod"
import { MediaUrl } from "./media"
import type { NodeKind, Project } from "./index"

// GET /api/tasks/:id/t3/preview?streamId=… returns HandoffPreview (defaults to main).
// All UI dispatches and sends require the reviewed snapshot's expectedVersion.
// v0.7 direct callers can omit it, without content-change or replay protection.
// They must still sync an uncertain thread before sending another message.
// The following five endpoints return TaskExecution. Match links to streams by streamId.
// GET  /api/tasks/:id/t3
// POST /api/tasks/:id/batches    { title, required?: boolean }  (default true)
// POST /api/streams/:id/dispatch { baseRef?, worktree?, branch?, message?, retry?, expectedVersion?, registerProject? }
//   First dispatch defaults to HEAD. Repeats look up the original project and code.
//   Only retry:true after failure can relaunch if no thread matches. An omitted
//   baseRef keeps the saved starting point. A match always keeps the original one.
// POST /api/streams/:id/send     { message: string, expectedVersion?: string }
// POST /api/streams/:id/sync     {}                   (read-only T3 refresh)
// A sync/dispatch issue is reflected in link.syncState, status (Chinese), lastError.
// POST /api/streams/:id/stage uses the existing StageCommand and returns WorkNode.
// Advance a batch from testing to human_accept to mark it ready for integration.
// Use the main stream's stage and revision for main actions, not the aggregated stage.

const text = z.string().trim().min(1)
const revision = z.number().int().positive()
const reportable = z.enum([
  "clarify",
  "plan",
  "review_plan",
  "coding",
  "review",
  "testing",
  "human_accept",
])
export const stageReport = z.strictObject({
  taskId: text,
  streamId: text,
  roundNo: revision,
  expectedStageRevision: revision,
  eventId: text,
  toStage: reportable,
  summary: text,
  evidence: z.json().optional(),
})
export type StageReport = z.infer<typeof stageReport>
export const batchCreate = z.strictObject({
  title: text,
  required: z.boolean().default(true),
})
export const streamDispatch = z.strictObject({
  baseRef: text.regex(/^[^\s\0-][^\s\0]*$/).optional(),
  worktree: z.boolean().optional(),
  branch: z.string().regex(/^(?!-)[^\s\0]*$/).optional(),
  registerProject: text.optional(),
  message: text.optional(),
  retry: z.boolean().optional(),
  expectedVersion: text.optional(),
}).refine((input) => !input.registerProject || (!!input.expectedVersion && !input.retry),
  "注册项目需要确认当前派发预览和目录")
export const streamSend = z.strictObject({ message: text, expectedVersion: text.optional() })

const stage = reportable.or(z.literal("completed"))
const nullable = z.string().nullable()
export const ExecutionStream = z.strictObject({
  id: text,
  taskNodeId: text,
  kind: z.enum(["main", "batch"]),
  title: text,
  position: z.number(),
  required: z.union([z.literal(0), z.literal(1)]),
  stage,
  stageRevision: revision,
  roundNo: revision,
  handoffReadyAt: nullable,
  cancelledAt: nullable,
  createdAt: text,
  updatedAt: text,
})
export type ExecutionStream = z.infer<typeof ExecutionStream>
export const T3Link = z.strictObject({
  id: text,
  streamId: text,
  dispatchCode: nullable,
  dispatchProject: nullable,
  dispatchBaseRef: nullable,
  dispatchWorktree: z.union([z.literal(0), z.literal(1)]),
  dispatchBranch: nullable,
  dispatchDirectory: nullable,
  environmentId: nullable,
  t3ThreadId: nullable,
  worktreePath: nullable,
  branch: nullable,
  runStatusRaw: nullable,
  latestRunId: nullable,
  pendingRequestCount: z.number().nullable(),
  pullRequests: z.array(z.string()), // HTTP(S) URLs
  deepLink: nullable,
  status: text,
  syncState: z.enum(["unknown", "dispatching", "synced", "stage_pending", "stale", "error"]),
  lastError: nullable,
  lastSummary: nullable,
  lastSyncedAt: nullable,
})
export type T3Link = z.infer<typeof T3Link>

// GET /api/tasks/:id/streams/:streamId/messages?limit=20
// A read-only window in chronological order. T3 supplies no cursor or timestamps.
export const threadMessageLimit = z.enum(["20", "50", "100"])
export type ThreadMessageLimit = z.infer<typeof threadMessageLimit>
export const ThreadMessages = z.object({
  messages: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    text: z.string(),
  })),
})
export type ThreadMessages = z.infer<typeof ThreadMessages>

export const TaskExecution = z.strictObject({
  taskId: text,
  stage, // Earliest of main and outstanding required batches.
  streams: z.array(ExecutionStream), // Main first, then batches in creation order.
  links: z.array(T3Link),
  history: z.array(
    z.strictObject({
      streamId: text,
      stageRevision: revision,
      roundNo: revision,
      fromStage: stage.nullable(),
      toStage: stage,
      action: text,
      summary: nullable,
      evidence: z.json().nullable(),
      createdAt: text,
    }),
  ),
})
export type TaskExecution = z.infer<typeof TaskExecution>

export const HandoffMedia = z.strictObject({
  url: MediaUrl,
  available: z.boolean(),
  source: z.enum(["task", "requirement", "origin"]).optional(),
})
export type HandoffMedia = z.infer<typeof HandoffMedia>

export type HandoffSection = { heading: string; content: string; nodeKind?: NodeKind; format?: "markdown" }

export type HandoffPreview = {
  version: string
  taskId: string
  stream: Pick<ExecutionStream, "id" | "kind" | "title" | "roundNo" | "stage" | "stageRevision">
  mode: "dispatch" | "retry" | "send" | "sync" | "thaw" | "configure" | "blocked"
  issue: string | null
  destination: { project: string; environment: string | null } | null
  targetChanged: boolean
  configuration: Pick<Project, "id" | "name" | "kind" | "description" | "localPath" | "t3ProjectId" | "t3EnvironmentId"> | null
  link: Pick<T3Link, "syncState" | "status" | "pendingRequestCount" | "lastError" | "deepLink" | "dispatchBaseRef" | "dispatchWorktree" | "dispatchBranch"> | null
  sections: HandoffSection[]
  media: HandoffMedia[]
}
