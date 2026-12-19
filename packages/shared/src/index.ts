import { z } from "zod"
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
export const CARD_WIDTH = 308
// A two-line title, two-line summary and Task footer fit in 200px, plus a 24px gap.
export const CARD_ROW_HEIGHT = 224

const size = { width: z.number().positive(), height: z.number().positive() }
const distinct = <T>(values: T[]) => new Set(values).size === values.length
const ids = z.array(id).min(1).refine(distinct, "请选择不同的记录")
const boundStages = z.array(Stage).refine(distinct, "阶段重复")
const priority = z.number().int().min(0).max(3)
const obj = z.strictObject
export const CanvasSpace = id
export type CanvasSpace = z.infer<typeof CanvasSpace>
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
  kind: projectFields.kind.default("workstream"),
})
export const projectPatch = obj(projectFields).partial()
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
export const LayoutPatch = obj({
  space: CanvasSpace,
  frames: z.array(frameLayout).refine((v) => distinct(v.map((o) => o.id))),
  nodes: z.array(nodeLayout).refine((v) => distinct(v.map((o) => o.id))),
})
export type LayoutPatch = z.infer<typeof LayoutPatch>
export const CanvasDelete = obj({
  space: CanvasSpace,
  nodeIds: z.array(id).refine(distinct),
  edgeIds: z.array(id).refine(distinct),
  frameIds: z.array(id).refine(distinct).default([]),
}).refine(({ nodeIds, edgeIds, frameIds }) =>
  nodeIds.length + edgeIds.length + frameIds.length > 0, "请先选择卡片、连线或矩形框")
export type CanvasDelete = z.infer<typeof CanvasDelete>
export const conversionTargets: Record<NodeKind, readonly NodeKind[]> = {
  idea: [],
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
})
export type NodeConvert = z.infer<typeof nodeConvert>
export const content = obj({ title, bodyMd: z.string().optional() })
export const nodeCreate = obj({
  ...content.shape,
  nodeKind: NodeKind,
  projectId: id.nullable().default(null),
  x: z.number().default(80),
  y: z.number().default(100),
  importance: priority.default(0),
  urgency: priority.default(0),
  cardColor: ColorToken.nullable().optional(),
  targetVersion: optionalText,
})
export const nodePatch = obj({
  ...content.shape,
  importance: priority,
  urgency: priority,
  cardColor: ColorToken.nullable().optional(),
  targetVersion: optionalText,
  expectedBodyRevision: Revision,
})
  .partial()
  .refine(
    (v) =>
      (v.title === undefined && v.bodyMd === undefined) ||
      v.expectedBodyRevision !== undefined,
    "编辑正文或标题需要版本号",
  )
export const merge = obj({
  sourceIds: z.array(id).min(2).refine(distinct),
  title,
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
  action: z.enum(["advance", "return", "accept"]),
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
  ...nodeCreate.shape,
  cardColor: ColorToken.nullable(),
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
const convertItem = obj({ title, bodyMd: z.string().default("") })
export const draftConvert = obj({
  expectedRevision: Revision,
  projectId: id.nullable(),
  nodeKind: ConvertKind,
  mode: z.enum(["single", "batch", "tree"]),
  title: title.optional(),
  items: z.array(convertItem).min(1).max(50),
  parentRequirementId: id.optional(),
  wrapInFrame: z.boolean().default(false),
  after: z
    .enum(["mark_converted", "archive", "keep"])
    .default("mark_converted"),
})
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
  nodes: z.array(WorkNode),
  frames: z.array(Frame),
  edges: z.array(Edge),
  progress: z.record(id, RequirementProgress),
})
export type Canvas = z.infer<typeof Canvas>
export const Board = obj({
  columns: z.array(Column),
  tasks: z.array(WorkNode),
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
