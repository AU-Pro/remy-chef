import type { ReactNode } from "react"
import {
  BellRing,
  CircleAlert,
  ClipboardList,
  FilePenLine,
  Lightbulb,
  Play,
  SquareCheck,
  StickyNote,
} from "lucide-react"
import {
  priorityOf,
  type NodeKind,
  type Project,
  type TaskAttention,
  type WorkNode,
} from "@remy/shared"
import { Badge } from "@/components/reui/badge"
import { cn } from "cn"
import { ProjectGlyph, projectBarClass, projectColorOf } from "./project-identity"

export type SignalNode = Pick<
  WorkNode,
  | "id"
  | "title"
  | "nodeKind"
  | "projectId"
  | "projectName"
  | "importance"
  | "urgency"
  | "cardColor"
  | "attention"
>

export type SignalRowProps = {
  node: SignalNode
  project?: Pick<Project, "id" | "name" | "icon" | "color" | "kind">
  lod?: boolean
  compactStatus?: boolean
  showProject?: boolean
  titleLines?: 1 | 2
  titleSlot?: ReactNode
  meta?: ReactNode
  trailing?: ReactNode
  actions?: ReactNode
}

const kindIcons: Record<NodeKind, typeof Lightbulb> = {
  idea: Lightbulb,
  proposal: FilePenLine,
  requirement: ClipboardList,
  task: SquareCheck,
  note: StickyNote,
}

const priorityVariant = {
  P0: "destructive-light",
  P1: "warning-light",
  P2: "info-light",
} as const

const colorNames: Record<NonNullable<WorkNode["cardColor"]>, string> = {
  muted: "岩雾",
  primary: "薰衣草",
  info: "天青",
  warning: "琥珀",
  success: "薄荷",
  destructive: "玫瑰",
}

export function attentionOf(attention: TaskAttention | null | undefined) {
  if (!attention) return null
  if (attention.needsMe) return { key: "needsMe", label: "需要我", variant: "warning-light" as const, Icon: BellRing }
  if (attention.abnormal) return { key: "abnormal", label: "异常", variant: "destructive-light" as const, Icon: CircleAlert }
  if (attention.running) return { key: "running", label: "T3 运行中", variant: "info-light" as const, Icon: Play }
  return null
}

export function SignalRow({
  node,
  project,
  lod = false,
  compactStatus = false,
  showProject = true,
  titleLines = 1,
  titleSlot,
  meta,
  trailing,
  actions,
}: SignalRowProps) {
  const KindIcon = kindIcons[node.nodeKind]
  const color = projectColorOf(project, node.projectId)
  const priority = priorityOf(node.importance, node.urgency)
  const attention = attentionOf(node.attention)
  const iconOnly = compactStatus || (priority === "P1" && attention?.key === "needsMe")
  return (
    <div
      className={cn("signal-row flex min-w-0 items-stretch gap-2", lod && "items-center")}
      data-lod={lod || undefined}
    >
      <span
        aria-hidden
        className={cn(
          "w-[3px] shrink-0 self-stretch rounded-full",
          color ? projectBarClass[color] : "bg-muted-foreground/40",
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className={cn("flex min-w-0 items-center gap-1.5", compactStatus ? "min-h-6" : "min-h-7")}>
          {showProject && !lod && <ProjectGlyph project={project ?? (node.projectId ? { kind: "workstream", icon: null } : null)} />}
          <KindIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="sr-only">{node.nodeKind}</span>
          <div
            className={cn(
              "task-title min-w-0 flex-1 text-sm leading-snug font-semibold",
              titleLines === 2 ? "line-clamp-2 wrap-anywhere" : "truncate",
            )}
            title={node.title}
          >
            {titleSlot ?? node.title}
          </div>
          {!lod && priority && (
            <Badge variant={priorityVariant[priority]} aria-label={"优先级 " + priority}>
              {priority}
            </Badge>
          )}
          {!lod && node.cardColor && (
            <span
              data-card-color={node.cardColor}
              title={"卡片标记色 · " + colorNames[node.cardColor]}
              aria-label={"卡片标记色 · " + colorNames[node.cardColor]}
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: `var(--board-tone-${node.cardColor}-title)` }}
            />
          )}
          {!lod && attention && (
            <Badge
              variant={attention.variant}
              aria-label={attention.label}
              title={attention.label}
            >
              <attention.Icon aria-hidden />
              {!iconOnly && attention.label}
            </Badge>
          )}
          {!lod && trailing}
        </div>
        {meta ? (
          <div className={cn("signal-meta min-w-0 text-xs text-muted-foreground", lod && "invisible")}>
            {meta}
          </div>
        ) : lod ? (
          <div className="signal-meta invisible min-w-0 text-xs text-muted-foreground" />
        ) : null}
      </div>
      {actions && (
        <div
          className={cn(
            "signal-actions flex shrink-0 items-center",
            lod && "pointer-events-none invisible",
          )}
          inert={lod || undefined}
        >
          {actions}
        </div>
      )}
    </div>
  )
}
