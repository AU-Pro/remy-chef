import { z } from "zod"
import { MediaUrl } from "./media"
import type { CanvasImage, NodeKind, Project } from "./index"

export const T3WorkflowMode = z.enum(["inherit", "multi_agent"])

const credentialKey =
  /key|token|secret|auth|password|cookie|credential|bearer/i

export const T3EngineOption = z.strictObject({
  id: z.string()
    .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/)
    .refine(id => !credentialKey.test(id), "禁止填写凭据类选项"),
  value: z.string()
    .regex(/^[A-Za-z0-9_][A-Za-z0-9_.:+/-]{0,127}$/),
})

export const T3Engine = z.strictObject({
  providerInstanceId: z.string()
    .regex(/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,63}$/),
  model: z.string()
    .regex(/^[A-Za-z0-9_][A-Za-z0-9_.:/+-]{0,127}$/),
  options: z.array(T3EngineOption)
    .max(16)
    .refine(
      items => new Set(items.map(item => item.id)).size === items.length,
      "模型选项名称不能重复",
    ),
  workflowMode: T3WorkflowMode,
})

export type T3Engine = z.infer<typeof T3Engine>
export type T3EngineOption = z.infer<typeof T3EngineOption>
export type T3WorkflowMode = z.infer<typeof T3WorkflowMode>

export type T3EnginePreset = {
  id: string
  label: string
  shortLabel: string
  engine: T3Engine
}

export const T3_ENGINE_PRESETS: readonly T3EnginePreset[] = [
  {
    id: "codex-astra", label: "Codex 6.3 Astra · ultra", shortLabel: "Codex",
    engine: {
      providerInstanceId: "codex", model: "gpt-6.3-astra",
      options: [{ id: "reasoningEffort", value: "ultra" }], workflowMode: "inherit",
    },
  },
  {
    id: "neon-multi", label: "多 Agent · Neon high", shortLabel: "Neon",
    engine: {
      providerInstanceId: "antigravity", model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "high" }], workflowMode: "multi_agent",
    },
  },
  {
    id: "cursor-opus", label: "Cursor Opus 5.5 · medium", shortLabel: "Opus",
    engine: {
      providerInstanceId: "cursor", model: "claude-opus-5-5",
      options: [{ id: "effort", value: "medium" }], workflowMode: "inherit",
    },
  },
]
export const DEFAULT_T3_ENGINE: T3Engine = T3_ENGINE_PRESETS[0].engine
export const WORKFLOW_MODE_DIRECTIVES = {
  inherit: null,
  multi_agent: "仅本次用多 agent 模式",
} as const

export function normalizeT3Engine(engine: T3Engine): T3Engine {
  const options = engine.options.map(({ id, value }) => ({ id, value }))
  options.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  return {
    providerInstanceId: engine.providerInstanceId,
    model: engine.model,
    options,
    workflowMode: engine.workflowMode,
  }
}

export function matchT3EnginePreset(engine: T3Engine): T3EnginePreset | undefined {
  const { providerInstanceId, model, options } = normalizeT3Engine(engine)
  return T3_ENGINE_PRESETS.find(({ engine: preset }) =>
    preset.providerInstanceId === providerInstanceId && preset.model === model &&
    JSON.stringify(normalizeT3Engine(preset).options) === JSON.stringify(options))
}

export function t3EngineShortLabel(engine: T3Engine): string {
  return matchT3EnginePreset(engine)?.shortLabel ?? engine.model
}

export type ThreadEngineResult = {
  engine: T3Engine | null
  source: "dispatch" | "live" | "unknown"
}
export type EngineSource = "dispatch" | "project" | "default"

// GET /api/tasks/:id/t3/preview?streamId=… returns HandoffPreview (defaults to main).
// All UI dispatches and sends require the reviewed snapshot's expectedVersion.
// Legacy text-only callers can omit it, without content-change or replay protection.
// They must still sync an uncertain thread before sending another message.
// The following five endpoints return TaskExecution. Match links to streams by streamId.
// GET  /api/tasks/:id/t3
// POST /api/tasks/:id/batches    { title, required?: boolean }  (default true)
// POST /api/streams/:id/dispatch { baseRef?, worktree?, branch?, message?, retry?, expectedVersion?, registerProject?, engine? }
//   First dispatch defaults to HEAD. Repeats look up the original project and code.
//   Only retry:true after failure can relaunch if no thread matches. An omitted
//   baseRef keeps the saved starting point. A match always keeps the original one.
// POST /api/streams/:id/send     { message: string, expectedVersion?: string }
// POST /api/streams/:id/sync     {} or { confirmImageReceipt: true, clientRequestId }
// Only a human may confirm a pending follow-up. Both forms are read-only in T3.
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
  engine: T3Engine.optional(),
}).refine((input) => !input.engine || !!input.expectedVersion, "指定主控需要预览版本")
  .refine((input) => !input.registerProject || (!!input.expectedVersion && !input.retry),
    "注册项目需要确认当前派发预览和目录")
export const streamSend = z.strictObject({ message: text, expectedVersion: text.optional() })
export const streamSync = z.union([
  z.strictObject({}),
  z.strictObject({ confirmImageReceipt: z.literal(true), clientRequestId: z.uuid() }),
])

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
  dispatchEngine: T3Engine.nullable(),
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

export const T3_IMAGE_LIMIT = 8
export const T3_IMAGE_MESSAGE_LIMIT = 120_000
export type HandoffImage = CanvasImage & { available: boolean }

export type HandoffSection = { heading: string; content: string; nodeKind?: NodeKind; format?: "markdown" }

export type HandoffPreview = {
  version: string
  projectDefaultEngine: T3Engine | null
  defaultEngine: T3Engine
  engineSource: EngineSource
  taskId: string
  stream: Pick<ExecutionStream, "id" | "kind" | "title" | "roundNo" | "stage" | "stageRevision">
  mode: "dispatch" | "retry" | "send" | "sync" | "thaw" | "configure" | "blocked"
  issue: string | null
  destination: { project: string; environment: string | null } | null
  targetChanged: boolean
  configuration: Pick<Project, "id" | "name" | "kind" | "description" | "icon" | "iconColor" | "color" | "defaultT3Engine" | "localPath" | "t3ProjectId" | "t3EnvironmentId"> | null
  link: Pick<T3Link, "syncState" | "status" | "pendingRequestCount" | "lastError" | "deepLink" | "dispatchBaseRef" | "dispatchWorktree" | "dispatchBranch" | "dispatchEngine"> | null
  sections: HandoffSection[]
  media: HandoffMedia[]
  imageSource: { id: string; kind: "task" | "requirement" }
  images: HandoffImage[]
  pendingRequestId: string | null
  pendingImageCount: number | null
}
