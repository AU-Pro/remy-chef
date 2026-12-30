import { z } from "zod"
import { MediaUrl } from "./media"
import { T3Engine } from "./t3"
export * from "./cryo"
export * from "./t3"
export * from "./media"
export { detectStrategy, splitDraft, type SplitStrategy } from "./draft-split"

export const stages = [
  "clarify",
  "plan",
  "review_plan",
  "coding",
  "review",
  "testing",
  "human_accept",
  "completed",
] as const
export const Stage = z.enum(stages)
export type Stage = z.infer<typeof Stage>
export const stageNames: Record<Stage, string> = {
  clarify: "澄清",
  plan: "规划",
  review_plan: "方案评审",
  coding: "开发",
  review: "代码评审",
  testing: "测试",
  human_accept: "人工验收",
  completed: "已完成",
}
export const NodeKind = z.enum([
  "idea",
  "proposal",
  "requirement",
  "task",
  "note",
])
export type NodeKind = z.infer<typeof NodeKind>
export const kindNames: Record<NodeKind, string> = {
  idea: "议题",
  proposal: "提案",
  requirement: "需求",
  task: "Task",
  note: "便签",
}
export const ColumnType = z.enum([
  "backlog",
  "active",
  "review",
  "done",
  "custom",
])
export const ColorToken = z.enum([
  "muted",
  "primary",
  "info",
  "warning",
  "success",
  "destructive",
])
export type ColorToken = z.infer<typeof ColorToken>
export const FrameStyleVariant = z.enum(["default", "inverse", "ghost"])
export const Revision = z.number().int().positive()
export type Revision = z.infer<typeof Revision>
export const id = z.string().trim().min(1)
const title = z.string().trim().min(1)
const optionalText = z.string().nullable().optional()
const point = { x: z.number(), y: z.number() }
export const CARD_WIDTH = 288
export const CARD_HEIGHT = 72
export const CARD_ROW_HEIGHT = CARD_HEIGHT + 24

type CardPosition = { x: number; y: number }

export function availableCardY(y: number, occupied: { y: number }[]) {
  for (const other of [...occupied].sort((a, b) => a.y - b.y)) {
    while (Math.abs(other.y - y) < CARD_ROW_HEIGHT) y += CARD_ROW_HEIGHT
  }
  return y
}

export function mergePosition(sources: CardPosition[], nodes: CardPosition[]) {
  const x = Math.max(...sources.map((source) => source.x)) + CARD_WIDTH + 32
  const occupied = nodes.filter((node) => Math.abs(node.x - x) < CARD_WIDTH)
  return { x, y: availableCardY(sources[0].y + 80, occupied) }
}

export function mergedBody(sources: Pick<WorkNode, "title" | "bodyMd">[]) {
  return sources.map((source) => "## " + source.title + "\n\n" + source.bodyMd).join("\n\n")
}

export const Priority = z.enum(["S", "P0", "P1", "P2", "P3"])
export type Priority = z.infer<typeof Priority>

export function priorityOf(
  importance: number,
  urgency: number,
): Priority | null {
  if (importance === 0 && urgency === 0) return null
  if (importance === 6 && urgency === 6) return "S"
  if (importance >= 4 && urgency >= 4) return "P0"
  if (urgency >= 4) return "P1"
  if (importance >= 4) return "P2"
  return "P3"
}

export const TaskAttention = z.strictObject({
  needsMe: z.boolean(),
  running: z.boolean(),
  abnormal: z.boolean(),
  pendingRequestCount: z.number().int().nonnegative(),
  stagePending: z.boolean(),
  dispatchFailed: z.boolean(),
  mainDispatched: z.boolean(),
  stalledDays: z.number().int().nonnegative(),
})

export type TaskAttention = z.infer<typeof TaskAttention>

const size = { width: z.number().positive(), height: z.number().positive() }
const distinct = <T>(values: T[]) => new Set(values).size === values.length
const ids = z.array(id).min(1).refine(distinct, "请选择不同的记录")
const imageIds = z.array(id).refine(distinct, "参考图不能重复").optional()
const boundStages = z.array(Stage).refine(distinct, "阶段重复")
const priority = z.number().int().min(0).max(6)
const obj = z.strictObject
export const CanvasSpace = id
export type CanvasSpace = z.infer<typeof CanvasSpace>
export const ProjectPreset = z.enum([
  "slate", "blue", "cyan", "teal", "emerald",
  "amber", "orange", "rose", "violet", "pink",
])
export type ProjectPreset = z.infer<typeof ProjectPreset>
export const HexColor = z.string().regex(/^#[\da-f]{6}$/i, "请选择六位 HEX 颜色")
export const ProjectColor = z.union([ProjectPreset, HexColor])
export type ProjectColor = z.infer<typeof ProjectColor>
export const CardSwatch = z.enum([
  "muted", "primary", "blue", "info", "teal", "success", "lime",
  "citron", "warning", "tangerine", "mocha", "destructive", "pink", "plum",
])
export type CardSwatch = z.infer<typeof CardSwatch>
export const CardColor = z.union([CardSwatch, HexColor])
export type CardColor = z.infer<typeof CardColor>
export const CardWash = z.enum(["deeper", "fade"])
export type CardWash = z.infer<typeof CardWash>
export const CardScheme = z.strictObject({
  cardColor: CardColor.nullable(),
  cardWash: CardWash.nullable(),
})
export type CardScheme = z.infer<typeof CardScheme>
const cardBorder = obj({
  borderWidth: z.number().int().min(0).max(4),
  borderColor: CardColor.nullable(),
})
export const IconName = z.enum([
  "star", "heart", "flag", "bookmark", "target", "zap", "flame", "rocket",
  "lightbulb", "palette", "pen", "book", "message", "calendar", "clock", "list",
  "code", "bug", "terminal", "database", "box", "folder", "briefcase", "check",
  "bell", "pin", "tag", "link", "file", "clipboard", "notebook", "search",
  "brain", "puzzle", "layers", "chart", "compass", "map", "globe", "users",
  "camera", "image", "music", "video", "mic", "coffee", "leaf", "sun",
])
export type IconName = z.infer<typeof IconName>
const singleEmoji = new RegExp("^\\p{RGI_Emoji}$", "v")
export const ProjectIcon = z.union([
  IconName,
  z.string().regex(singleEmoji, "请选择图标或输入一个 Emoji"),
])
export type ProjectIcon = z.infer<typeof ProjectIcon>
const iconFields = {
  icon: ProjectIcon.nullable(),
  iconColor: ProjectColor.nullable(),
}
const projectIdentity = {
  ...iconFields,
  color: ProjectColor.nullable(),
  defaultT3Engine: T3Engine.nullable(),
}
const projectFields = {
  name: title,
  kind: z.enum(["code", "workstream"]),
  description: optionalText,
  localPath: optionalText,
  t3EnvironmentId: optionalText,
  t3ProjectId: optionalText,
}
export const projectCreate = obj({
  ...projectFields,
  ...obj(projectIdentity).partial().shape,
  kind: projectFields.kind.default("workstream"),
})
export const projectPatch = obj({ ...projectFields, ...projectIdentity }).partial()
export const boardMode = obj({ mode: z.enum(["global", "custom"]) })
export const frameCreate = obj({
  projectId: id.nullable().default(null),
  title,
  ...point,
  ...size,
  styleVariant: FrameStyleVariant.default("default"),
})
export const framePatch = obj({
  title,
  styleVariant: FrameStyleVariant,
}).partial()
const frameLayout = obj({
  id,
  ...point,
  ...size,
  expectedLayoutRevision: Revision,
})
const nodeLayout = obj({
  id,
  ...point,
  frameId: id.nullable(),
  expectedLayoutRevision: Revision,
})
export const canvasImageCreate = obj({ projectId: id.nullable(), url: MediaUrl, ...point })
export const CanvasImage = obj({
  id,
  ...canvasImageCreate.shape,
  layoutRevision: Revision,
  archivedAt: z.string().nullable(),
})
export type CanvasImage = z.infer<typeof CanvasImage>
export const LayoutPatch = obj({
  space: CanvasSpace,
  frames: z.array(frameLayout).refine((v) => distinct(v.map((o) => o.id))),
  nodes: z.array(nodeLayout).refine((v) => distinct(v.map((o) => o.id))),
  images: z.array(nodeLayout.omit({ frameId: true })).refine((v) => distinct(v.map((o) => o.id))).optional(),
})
export type LayoutPatch = z.infer<typeof LayoutPatch>
export const CanvasDelete = obj({
  space: CanvasSpace,
  nodeIds: z.array(id).refine(distinct),
  edgeIds: z.array(id).refine(distinct),
  frameIds: z.array(id).refine(distinct).default([]),
  imageIds,
}).refine(({ nodeIds, edgeIds, frameIds, imageIds }) =>
  nodeIds.length + edgeIds.length + frameIds.length + (imageIds?.length ?? 0) > 0,
  "请先选择卡片、连线、矩形框或图片")
export type CanvasDelete = z.infer<typeof CanvasDelete>
export const conversionTargets: Record<NodeKind, readonly NodeKind[]> = {
  idea: ["requirement"],
  proposal: ["requirement"],
  requirement: ["proposal", "task"],
  task: ["requirement"],
  note: [],
}
export const nodeConvert = obj({
  space: CanvasSpace,
  fromKind: NodeKind,
  toKind: NodeKind,
  expectedBodyRevision: Revision,
  imageIds,
})
export type NodeConvert = z.infer<typeof nodeConvert>
export const content = obj({ title, bodyMd: z.string().optional() })
const nodeFields = {
  ...content.shape,
  nodeKind: NodeKind,
  projectId: id.nullable().default(null),
  x: z.number().default(80),
  y: z.number().default(100),
  importance: priority.default(0),
  urgency: priority.default(0),
  ...CardScheme.partial().shape,
  ...cardBorder.partial().shape,
  ...obj(iconFields).partial().shape,
  targetVersion: optionalText,
}
export const nodeCreate = obj({ ...nodeFields, imageIds }).refine(
  (v) => !v.imageIds?.length || v.nodeKind === "requirement",
  "仅新建需求时可选择参考图",
)
export const nodePatch = obj({
  ...content.shape,
  imageIds,
  importance: priority,
  urgency: priority,
  ...CardScheme.partial().shape,
  ...cardBorder.partial().shape,
  ...obj(iconFields).partial().shape,
  targetVersion: optionalText,
  expectedBodyRevision: Revision,
})
  .partial()
  .refine(
    (v) =>
      (v.title === undefined && v.bodyMd === undefined && v.imageIds === undefined) ||
      v.expectedBodyRevision !== undefined,
    "编辑正文、标题或参考图需要版本号",
  )
export const merge = obj({
  sourceIds: z.array(id).min(2).refine(distinct),
  title,
  imageIds,
})
export const split = obj({
  sourceId: id,
  children: z
    .array(
      obj({
        ...content.shape,
        nodeKind: z.enum(["idea", "proposal"]).optional(),
      }),
    )
    .min(2),
})
export const quickTask = obj({ sourceId: id, title })
export const freeze = obj({ nodeIds: ids })
export const EdgeSide = z.enum(["left", "right", "top", "bottom"])
export const visualEdge = obj({
  sourceNodeId: id,
  targetNodeId: id,
  sourceSide: EdgeSide.default("right"),
  targetSide: EdgeSide.default("left"),
})
export const StageCommand = obj({
  action: z.enum(["advance", "return", "accept", "complete"]),
  expectedStageRevision: Revision,
  toStage: Stage.optional(),
  reason: z.string().optional(),
})
export type StageCommand = z.infer<typeof StageCommand>
const viewFields = {
  track: z.enum(["project", "global"]),
  filter: id,
  requirementId: id.optional(),
}
const validView = (v: { track: string; filter: string }) =>
  v.track === "global" || !["all", "none"].includes(v.filter)
export const BoardView = obj(viewFields).refine(validView, "项目轨需要具体项目")
export type BoardView = z.infer<typeof BoardView>
export const BoardMove = obj({
  view: BoardView,
  taskId: id,
  fromColumnId: id,
  toColumnId: id,
  beforeTaskId: id.optional(),
  afterTaskId: id.optional(),
  ...StageCommand.pick({ expectedStageRevision: true, reason: true }).shape,
  action: StageCommand.shape.action.optional(),
})
export type BoardMove = z.infer<typeof BoardMove>
export const boardDividerCreate = obj({ projectId: id.nullable(), columnId: id, afterTaskId: id })
export const BoardDivider = obj({ id, ...boardDividerCreate.shape })
export type BoardDivider = z.infer<typeof BoardDivider>
const scope = {
  scope: z.enum(["project", "global"]),
  projectId: id.nullable().optional(),
}
const colFields = {
  name: title,
  subtitle: optionalText,
  columnType: ColumnType,
  boundStages,
  colorToken: ColorToken.nullable(),
}
export const columnCreate = obj({
  ...scope,
  ...colFields,
  columnType: ColumnType.default("custom"),
  boundStages: boundStages.default([]),
  colorToken: ColorToken.nullable().default(null),
})
export const columnPatch = obj(colFields).partial()
export const columnOrder = obj({ ...scope, columnIds: ids })
export const columnDelete = obj({ replacementColumnId: id.optional() })
export const settingsPatch = obj({
  theme: z.enum(["light", "dark", "system"]),
  navDock: z.enum(["left", "right"]),
  navCollapsed: z.boolean(),
}).partial()
export const Settings = settingsPatch.required()
export type Settings = z.infer<typeof Settings>
export const Actor = obj({
  actorKind: z.enum(["human", "agent", "bridge"]),
  actorId: id,
  source: id,
  sourceEventKey: id.optional(),
})
export type ActorContext = z.infer<typeof Actor>
export const ErrorCode = z.enum([
  "forbidden",
  "not_found",
  "invalid_input",
  "revision_conflict",
  "t3_project_unregistered",
  "conflict",
  "media_unavailable",
  "media_too_large",
  "unsupported_media_type",
  "internal_error",
])
export const ApiError = obj({
  error: obj({
    code: ErrorCode,
    message: z.string(),
    details: z.unknown().optional(),
  }),
})
const common = { id, createdAt: z.string(), updatedAt: z.string() }
export const Project = obj({
  ...common,
  ...projectFields,
  ...projectIdentity,
  // v7 allowed any single visible grapheme. Preserve it on read.
  icon: z.string().nullable(),
  boardMode: boardMode.shape.mode,
  sortKey: z.number(),
  archivedAt: z.string().nullable(),
})
export type Project = z.infer<typeof Project>
export type ProjectSummary = Pick<Project, "id" | "name" | "archivedAt"> & {
  nodeCount: number
  draftCount: number
}
export const Column = obj({
  ...common,
  ...scope,
  ...colFields,
  position: z.number(),
  updatedBy: z.enum(["human", "agent"]),
  activeCount: z.number(),
  archivedCount: z.number(),
})
export type Column = z.infer<typeof Column>
export const Frame = obj({
  ...common,
  ...frameCreate.shape,
  zIndex: z.number(),
  sortKey: z.number(),
  layoutRevision: Revision,
})
export type Frame = z.infer<typeof Frame>
export const WorkNode = obj({
  ...common,
  ...nodeFields,
  images: z.array(CanvasImage).optional(),
  ...CardScheme.shape,
  ...cardBorder.shape,
  ...iconFields,
  bodyMd: z.string(),
  bodyRevision: Revision,
  layoutRevision: Revision,
  status: z.enum(["open", "snoozed", "merged", "completed"]),
  canvasFrameId: id.nullable(),
  boardColumnId: id.nullable(),
  globalBoardColumnId: id.nullable(),
  boardPosition: z.number().nullable(),
  globalBoardPosition: z.number().nullable(),
  lastProgressAt: z.string(),
  cryoOverride: z.enum(["none", "frozen", "thawed"]),
  archivedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  stage: Stage.nullable(),
  stageRevision: Revision.nullable(),
  roundNo: z.number().nullable(),
  streamId: id.nullable(),
  attention: TaskAttention.nullable(),
  t3DeepLink: z.string().nullish(),
  t3Status: z.string().nullish(),
  t3Summary: z.string().nullish(),
  downstreamStage: Stage.optional(),
  projectName: z.string().nullable(),
})
export type WorkNode = z.infer<typeof WorkNode>
export const DraftStatus = z.enum(["active", "converted", "archived"])
export const ConvertKind = z.enum(["idea", "proposal", "requirement", "task"])
export const draftCreate = obj({
  title: title.default("未命名草稿"),
  bodyMd: z.string().default(""),
  projectId: id.nullable().default(null),
})
export const draftPatch = obj({
  title,
  bodyMd: z.string(),
  projectId: id.nullable(),
  pinned: z.boolean(),
  status: z.enum(["active", "archived"]),
  expectedRevision: Revision,
})
  .partial()
  .refine(
    (v) =>
      (v.title === undefined && v.bodyMd === undefined) ||
      v.expectedRevision !== undefined,
    "编辑草稿内容需要版本号",
  )
export const NodeRef = obj({
  id,
  title: z.string(),
  nodeKind: NodeKind,
  archived: z.boolean(),
  stage: Stage.nullable(),
})
export type NodeRef = z.infer<typeof NodeRef>
export const DraftLink = NodeRef.extend({ exists: z.boolean() })
export type DraftLink = z.infer<typeof DraftLink>
export const MdDraft = obj({
  ...common,
  title: z.string(),
  bodyMd: z.string(),
  projectId: id.nullable(),
  projectName: z.string().nullable(),
  status: DraftStatus,
  revision: Revision,
  pinned: z.boolean(),
  convertedAt: z.string().nullable(),
  archivedAt: z.string().nullable(),
  links: z.array(DraftLink),
})
export type MdDraft = z.infer<typeof MdDraft>
const convertItem = obj({ title, bodyMd: z.string().default(""), imageIds })
export const draftConvert = obj({
  expectedRevision: Revision,
  projectId: id.nullable(),
  nodeKind: ConvertKind,
  mode: z.enum(["single", "batch", "tree"]),
  title: title.optional(),
  items: z.array(convertItem).min(1).max(50),
  imageIds,
  parentRequirementId: id.optional(),
  wrapInFrame: z.boolean().default(false),
  after: z
    .enum(["mark_converted", "archive", "keep"])
    .default("mark_converted"),
})
  .refine(
    (v) => v.mode === "batch" ? v.imageIds === undefined : v.items.every((item) => item.imageIds === undefined),
    "批量转换时请为每条需求单独选图，其他模式请为整篇选图",
  )
  .refine(
    (v) => v.nodeKind === "requirement" || (!v.imageIds?.length && !v.items.some((item) => item.imageIds?.length)),
    "仅转换为需求时可选择参考图",
  )
  .refine(
    (v) => v.mode !== "single" || v.items.length === 1,
    "整篇转换只生成 1 个节点",
  )
  .refine(
    (v) => v.mode !== "tree" || v.nodeKind === "requirement",
    "需求加子 Task 仅用于需求",
  )
  .refine(
    (v) => !v.parentRequirementId || v.nodeKind === "task",
    "只有 Task 可挂到需求下",
  )
export const ConvertResult = obj({
  draft: MdDraft,
  created: z.array(WorkNode),
  frameId: id.nullable(),
})
export type ConvertResult = z.infer<typeof ConvertResult>
export const TaskLineage = obj({
  requirement: NodeRef.nullable(),
  origin: NodeRef.nullable(),
  sourceCount: z.number(),
})
export const RequirementProgress = obj({
  total: z.number(),
  completed: z.number(),
  ratio: z.number(),
})
export const Pipeline = obj({
  space: id,
  projects: z.number(),
  topics: obj({ open: z.number(), merged: z.number(), snoozed: z.number() }),
  requirements: obj({ open: z.number(), completed: z.number() }),
  tasks: obj({ active: z.number(), completed: z.number(), total: z.number() }),
  progress: z.number(),
})
export type Pipeline = z.infer<typeof Pipeline>
export const Edge = obj({
  id,
  ...visualEdge.shape,
  relation: z.enum(["reference", "split", "merge", "derive"]),
  isVisualOnly: z.number(),
  activityEventId: id.nullable(),
  createdAt: z.string(),
})
export type Edge = z.infer<typeof Edge>
export const Canvas = obj({
  space: CanvasSpace,
  images: z.array(CanvasImage).optional(),
  nodes: z.array(WorkNode),
  frames: z.array(Frame),
  edges: z.array(Edge),
  progress: z.record(id, RequirementProgress),
})
export type Canvas = z.infer<typeof Canvas>
export const BoardTask = WorkNode.extend({
  nodeKind: z.literal("task"),
  stage: Stage,
  streamId: id,
  stageRevision: Revision,
  attention: TaskAttention,
})
export type BoardTask = z.infer<typeof BoardTask>
export const ArchivedTask = obj({
  id,
  projectId: id.nullable(),
  title,
  archivedAt: z.string(),
  ...iconFields,
  ...CardScheme.shape,
  ...cardBorder.shape,
})
export type ArchivedTask = z.infer<typeof ArchivedTask>
export const Board = obj({
  columns: z.array(Column),
  dividers: z.array(BoardDivider).optional(),
  tasks: z.array(BoardTask),
  archivedTasks: z.array(ArchivedTask).default([]),
  stalledThresholdDays: z.number().int().positive(),
  lineage: z.record(id, TaskLineage),
})
export type Board = z.infer<typeof Board>
export const Detail = obj({
  node: WorkNode,
  sources: z.array(WorkNode),
  children: z.array(WorkNode),
  canComplete: z.boolean(),
  sourceCount: z.number(),
})
export type Detail = z.infer<typeof Detail>
export const History = obj({
  stageRevision: Revision,
  roundNo: z.number(),
  fromStage: Stage.nullable(),
  toStage: Stage,
  action: z.string(),
  summary: z.string().nullable(),
  createdAt: z.string(),
})
export const Event = obj({
  id,
  type: z.string(),
  actorId: id,
  occurredAt: z.string(),
  payloadJson: z.string(),
})
export const MainStream = obj({
  ...common,
  taskNodeId: id,
  kind: z.literal("main"),
  title,
  position: z.number().int().nonnegative(),
  required: z.literal(1),
  stage: Stage,
  stageRevision: Revision,
  roundNo: Revision,
  handoffReadyAt: z.string().nullable(),
  cancelledAt: z.null(),
})
export type MainStream = z.infer<typeof MainStream>
export const Process = obj({
  mainStream: MainStream,
  node: WorkNode,
  parent: WorkNode.nullable(),
  sources: z.array(WorkNode),
  parentCanComplete: z.boolean(),
  history: z.array(History),
  events: z.array(Event),
})
export type Process = z.infer<typeof Process>
export const Counts = obj({
  removed: z.number(),
  retained: z.number(),
  loaded: z.number(),
})
export const Preview = obj({ clear: Counts, reload: Counts })
export type Preview = z.infer<typeof Preview>
