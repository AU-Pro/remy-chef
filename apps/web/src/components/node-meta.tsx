import {
  FileText,
  Layers,
  Lightbulb,
  SquareCheck,
  StickyNote,
  type LucideIcon,
} from "lucide-react"
import { stageNames, type NodeKind, type WorkNode } from "@remy/shared"
import { Badge } from "@/components/reui/badge"
import { IconTile } from "@/components/reui/icon-tile"

export const kindIcons: Record<NodeKind, LucideIcon> = {
  idea: Lightbulb,
  proposal: FileText,
  requirement: Layers,
  task: SquareCheck,
  note: StickyNote,
}
/** Categorical identity per node kind (not state), so raw palette with dark pairs. */
export const kindTones: Record<NodeKind, string> = {
  idea: "text-amber-600 dark:text-amber-400",
  proposal: "text-sky-600 dark:text-sky-400",
  requirement: "text-primary",
  task: "text-emerald-600 dark:text-emerald-400",
  note: "text-muted-foreground",
}

export function KindTile({ kind }: { kind: NodeKind }) {
  const Icon = kindIcons[kind]
  return (
    <IconTile size="xs" variant="soft" className={kindTones[kind]}>
      <Icon />
    </IconTile>
  )
}

export function StageBadge({ stage }: { stage: WorkNode["stage"] }) {
  if (!stage) return null
  return (
    <Badge
      variant={
        stage === "completed"
          ? "success-light"
          : stage === "human_accept"
            ? "warning-light"
            : "primary-light"
      }
    >
      {stageNames[stage]}
    </Badge>
  )
}

export const summary = (md: string) =>
  md
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean)
    ?.replace(/^(#+|[-*]|\d+\.)\s*(\[[ xX]\]\s*)?/, "")
