import { z } from "zod"
import type { WorkNode } from "./index"

const id = z.string().trim().min(1)
const summary = z.string().trim().min(1)
const day = z.number().int().positive()
export const cryoThresholds = z.strictObject({
  chilled: day,
  frozen: day,
  freezeDried: day,
}).refine(
  ({ chilled, frozen, freezeDried }) => chilled < frozen && frozen < freezeDried,
  "请按从小到大的顺序填写三个正整数",
)
export type CryoThresholds = z.infer<typeof cryoThresholds>
export const defaultCryoThresholds: CryoThresholds = { chilled: 7, frozen: 14, freezeDried: 30 }

export const cryoLevels = ["dry", "chilled", "frozen", "freezeDried"] as const
export type CryoLevel = typeof cryoLevels[number]
export const cryoNames: Record<CryoLevel, string> = {
  dry: "干爽",
  chilled: "冷藏",
  frozen: "冷冻",
  freezeDried: "真空冻干",
}

export const cryoQuery = z.strictObject({
  projectId: id.nullable().optional(),
  level: z.enum(cryoLevels).optional(),
})
export type CryoQuery = z.infer<typeof cryoQuery>
export const mergeSuggestion = z.strictObject({
  nodeIds: z.array(id).min(2).refine((ids) => new Set(ids).size === ids.length, "请选择不同的提案"),
  summary,
})
export type MergeSuggestion = z.infer<typeof mergeSuggestion>
export const reminderInput = z.strictObject({ nodeId: id, summary })
export type ReminderInput = z.infer<typeof reminderInput>

export type CryoNode = Pick<WorkNode,
  "id" | "projectId" | "projectName" | "nodeKind" | "title" | "lastProgressAt" | "status" | "cryoOverride"
  | "importance" | "urgency" | "cardColor" | "cardWash" | "borderWidth" | "borderColor"
  | "icon" | "iconColor" | "targetVersion" | "attention"
> & {
  days: number
  level: CryoLevel
  coolingSince: string
  reminder: string | null
}
export type CryoSuggestion = MergeSuggestion & { id: string; projectId: string | null }
export type CryoSpace = {
  thresholds: CryoThresholds
  lastScanAt: string | null
  nodes: CryoNode[]
  suggestions: CryoSuggestion[]
}

export function filterCryoByLevel(space: CryoSpace, level?: CryoLevel): CryoSpace {
  if (!level) return space
  const nodes = space.nodes.filter((node) => node.level === level)
  const ids = new Set(nodes.map((node) => node.id))
  const suggestions = space.suggestions.filter((group) => group.nodeIds.some((id) => ids.has(id)))
  return { ...space, nodes, suggestions }
}
