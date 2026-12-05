import type { ReactNode } from "react"
import { motion } from "motion/react"
import { ChevronRight } from "lucide-react"
import { cn } from "cn"
import type { Pipeline } from "@remy/shared"
import { useResource } from "@/lib/api"
import { Frame, FramePanel } from "@/components/reui/frame"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { SPRING } from "@/app/motion"
import { useWorkbench, type View } from "@/app/workbench-state"

function Count({ value }: { value: number | undefined }) {
  return value === undefined ? (
    <Skeleton className="h-3.5 w-4" />
  ) : (
    <span className="font-semibold text-foreground tabular-nums">{value}</span>
  )
}

function Step({
  label,
  children,
  onClick,
  title,
}: {
  label: string
  children: ReactNode
  onClick?: () => void
  title?: string
}) {
  const body = (
    <>
      <span className="text-muted-foreground">{label}</span>
      {children}
    </>
  )
  const base =
    "relative z-10 flex shrink-0 items-center gap-1.5 px-2 py-1 text-xs whitespace-nowrap"
  return onClick ? (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cn(
        base,
        "rounded-md transition-[color,background-color,border-color,scale] outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.98] motion-reduce:transition-none",
      )}
    >
      {body}
    </button>
  ) : (
    <span className={base}>{body}</span>
  )
}

function Zone({
  active,
  label,
  children,
}: {
  active: boolean
  label: string
  children: ReactNode
}) {
  return (
    <div
      role="group"
      aria-label={label}
      aria-current={active ? "page" : undefined}
      className="relative flex items-center"
    >
      {active && (
        <motion.span
          layoutId="pipeline-zone"
          transition={SPRING}
          className="absolute inset-0 rounded-md bg-muted dark:bg-muted/60"
        />
      )}
      {children}
    </div>
  )
}

const Chevron = () => (
  <ChevronRight
    aria-hidden
    className="size-3.5 shrink-0 text-muted-foreground/60"
  />
)

export function PipelineStrip() {
  const wb = useWorkbench()
  const scope = wb.view === "board" ? wb.boardFilter : wb.space
  const q = useResource<Pipeline>("/pipeline?space=" + encodeURIComponent(scope))
  const p = q.data
  const go = (view: View) => () => wb.setView(view)
  const pct = p ? Math.round(p.progress * 100) : 0
  return (
    <Frame spacing="xs" className="w-fit max-w-full bg-float">
      <FramePanel className="flex items-center gap-0.5 overflow-x-auto">
        <Step label="项目">
          <Count value={p?.projects} />
        </Step>
        <Chevron />
        <Zone active={wb.view === "canvas"} label="菜单设计台阶段">
          <Step
            label="议题"
            title={p ? `开放 ${p.topics.open} · 冻结 ${p.topics.snoozed} · 已汇聚 ${p.topics.merged}` : undefined}
            onClick={() => wb.focusCanvas({ kind: "topic" })}
          >
            <Count value={p && p.topics.open + p.topics.snoozed} />
          </Step>
          <Chevron />
          <Step
            label="需求"
            title={p ? `开放 ${p.requirements.open} · 已完结 ${p.requirements.completed}` : undefined}
            onClick={() => wb.focusCanvas({ kind: "requirement" })}
          >
            <Count value={p?.requirements.open} />
          </Step>
        </Zone>
        <Chevron />
        <Zone active={wb.view === "board"} label="后厨看板阶段">
          <Step
            label="任务"
            title={p ? `进行中 ${p.tasks.active} · 已完成 ${p.tasks.completed}` : undefined}
            onClick={go("board")}
          >
            <Count value={p?.tasks.active} />
          </Step>
          <Chevron />
          <Step label="执行进度" onClick={go("board")}>
            <Progress
              value={pct}
              aria-label="执行进度"
              className="w-24 gap-0 [&_[data-slot=progress-indicator]]:bg-brand"
            />
            <span className="font-semibold text-foreground tabular-nums">
              {p ? pct + "%" : "—"}
            </span>
          </Step>
        </Zone>
      </FramePanel>
    </Frame>
  )
}
