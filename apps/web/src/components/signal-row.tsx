import type { CSSProperties, ReactNode } from "react"
import { BellRing, CircleAlert, Play } from "lucide-react"
import {
  kindNames, priorityOf, type ColorToken,
  type TaskAttention, type WorkNode,
} from "@remy/shared"
import { Badge } from "@/components/reui/badge"
import { colorLabels } from "@/features/board/board-colors"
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

const priorityVariant = {
  P0: "destructive-light",
  P1: "warning-light",
  P2: "info-light",
} as const

const urgencyTones = [
  "bg-green-200 dark:bg-green-900",
  "bg-green-500 dark:bg-green-400",
  "bg-red-500 dark:bg-red-400",
  "bg-fuchsia-600 dark:bg-fuchsia-400",
]
export const levels = ["未标记", "低", "中", "高"]

export function attentionOf(attention: TaskAttention | null | undefined) {
  if (!attention) return null
  if (attention.needsMe) return { key: "needsMe", label: "需要我", variant: "warning-light" as const, Icon: BellRing }
  if (attention.abnormal) return { key: "abnormal", label: "异常", variant: "destructive-light" as const, Icon: CircleAlert }
  if (attention.running) return { key: "running", label: "T3 运行中", variant: "info-light" as const, Icon: Play }
  return null
}

export function signalCardStyle(color: SignalNode["cardColor"]): CSSProperties | undefined {
  if (!color) return
  const custom = color.startsWith("#")
  const light = custom ? color : `var(--board-tone-${color}-tint)`
  const dark = custom ? color : `var(--board-tone-${color}-title)`
  return {
    "--signal-light": `color-mix(in srgb, ${light} 16%, var(--card))`,
    "--signal-dark": `color-mix(in srgb, ${dark} 16%, var(--card))`,
    "--signal-start": "var(--signal-surface)",
  } as CSSProperties
}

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
  return (
    <div className={cn("signal-row flex min-w-0 items-start gap-1", board && priority && actions && "pr-6")}
      data-lod={lod || undefined} data-card-color={node.cardColor}>
      <span data-urgency={node.urgency} aria-label={"紧急度 · " + levels[node.urgency]}
        className={cn("pointer-events-none absolute bottom-1.5 left-2 rounded-full",
          board ? "w-2" : "w-3", !board && priority && !lod ? "top-5" : "top-1.5", urgencyTones[node.urgency])} />
      {node.cardColor && (
        <span className="sr-only">卡片标记色 · {colorLabels[node.cardColor as ColorToken] ?? node.cardColor}</span>
      )}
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
          <Badge radius="full" variant={priorityVariant[priority]} className="dark:[--info:var(--board-tone-primary-title)]" aria-label={"优先级 " + priority}>{priority}</Badge>
        </span>
      )}
    </div>
  )
}
