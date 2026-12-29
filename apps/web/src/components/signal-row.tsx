import type { ReactNode } from "react"
import { BellRing, CircleAlert, Play } from "lucide-react"
import {
  kindNames, priorityOf,
  type TaskAttention, type WorkNode,
} from "@remy/shared"
import { Badge } from "@/components/reui/badge"
import { cardColorLabel } from "@/components/card-colors"
import { PriorityBadge } from "@/components/priority-badge"
import { cn } from "cn"
import { CustomGlyph } from "./project-identity"

export type SignalNode = Pick<WorkNode,
  "id" | "title" | "nodeKind" | "projectId" | "projectName" | "importance" | "urgency"
  | "cardColor" | "icon" | "iconColor" | "attention"
>

export type SignalRowProps = {
  node: SignalNode
  lod?: boolean
  board?: boolean
  titleSlot?: ReactNode
  meta?: ReactNode
  trailing?: ReactNode
  actions?: ReactNode
}

export const importanceLevels = ["待定", "很低", "低", "中", "高", "很高", "关键"] as const
export const urgencyLevels = ["待定", "很低", "低", "中", "高", "很高", "紧急"] as const
export const levels = urgencyLevels

const urgencyTones = [
  "bg-(--urgency-0)",
  "bg-(--urgency-1)",
  "bg-(--urgency-2)",
  "bg-(--urgency-3)",
  "bg-(--urgency-4)",
  "bg-(--urgency-5)",
  "bg-(--urgency-6)",
] as const

export function urgencyToneClass(urgency: number) {
  return urgencyTones[urgency] ?? urgencyTones[0]
}

export function attentionOf(attention: TaskAttention | null | undefined) {
  if (!attention) return null
  if (attention.needsMe) return { key: "needsMe", label: "需要我", variant: "warning-light" as const, Icon: BellRing }
  if (attention.abnormal) return { key: "abnormal", label: "异常", variant: "destructive-light" as const, Icon: CircleAlert }
  if (attention.running) return { key: "running", label: "T3 运行中", variant: "info-light" as const, Icon: Play }
  return null
}

export { cardSurfaceStyle as signalCardStyle } from "@/components/card-colors"

export function SignalTitle({ node }: { node: SignalNode }) {
  return (
    <span className="line-clamp-2 wrap-anywhere">
      {node.icon && <CustomGlyph icon={node.icon} color={node.iconColor} className="mr-1 [&:is(svg)]:align-[-0.18em]" />}
      {node.title}
    </span>
  )
}

export function SignalRow({ node, lod = false, board = false, titleSlot, meta, trailing, actions }: SignalRowProps) {
  const priority = priorityOf(node.importance, node.urgency)
  const attention = attentionOf(node.attention)
  const urgency = Number.isInteger(node.urgency) && node.urgency >= 0 && node.urgency <= 6 ? node.urgency : 0
  const urgencyLabel = urgencyLevels[urgency]
  return (
    <div className={cn("signal-row flex min-w-0 items-start gap-1", board && priority && actions && "pr-6")}
      data-lod={lod || undefined} data-card-color={node.cardColor ?? undefined}>
      <span data-urgency={urgency} aria-label={"紧急度 " + urgency + "，" + urgencyLabel}
        className={cn(
          "pointer-events-none absolute bottom-1.5 left-2 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0_/_0.07)] dark:shadow-none",
          board ? "w-2" : "w-3",
          !board && priority && !lod ? "top-5" : "top-1.5",
          urgencyToneClass(urgency),
        )} />
      {node.cardColor && (
        <span className="sr-only">卡片标记色 · {cardColorLabel(node.cardColor)}</span>
      )}
      {!priority && <span className="sr-only">优先级 待定</span>}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className={cn("flex min-h-6 min-w-0 items-start gap-1", board && priority && !actions && "pr-6")}>
          <span className="sr-only">{kindNames[node.nodeKind]}</span>
          <div className="task-title min-w-0 flex-1 text-sm leading-snug font-semibold" title={node.title}>
            {titleSlot ?? <SignalTitle node={node} />}
          </div>
          {attention && (
            <span className={lod ? "invisible" : undefined} aria-hidden={lod || undefined}>
              <Badge variant={attention.variant} aria-label={attention.label} title={attention.label}>
                <attention.Icon aria-hidden />
              </Badge>
            </span>
          )}
        </div>
        {(meta || trailing) && (
          <div className={cn("signal-meta flex min-w-0 items-center gap-1 text-xs text-muted-foreground", lod && "invisible")}>
            <div className="min-w-0 flex-1">{meta}</div>
            {trailing}
          </div>
        )}
      </div>
      {actions && (
        <div className={cn("signal-actions flex shrink-0 items-center", lod && "invisible")} inert={lod || undefined}>
          {actions}
        </div>
      )}
      {priority && (
        <span className={cn("signal-priority pointer-events-none absolute -top-1 z-20 inline-flex rounded-full bg-card",
          board ? "right-0" : "left-0", lod && "invisible")} aria-hidden={lod || undefined}>
          <PriorityBadge priority={priority} />
        </span>
      )}
    </div>
  )
}
