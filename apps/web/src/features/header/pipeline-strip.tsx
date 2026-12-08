import {
  BriefcaseBusiness,
  ClipboardList,
  Gauge,
  Lightbulb,
  ListChecks,
  type LucideIcon,
} from "lucide-react"
import type { ReactNode } from "react"
import type { Pipeline } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useResource } from "@/lib/api"
import { useWorkbench } from "@/app/workbench-state"

function Step({
  label,
  hint,
  icon: Icon,
  value,
  active,
  onClick,
  children,
}: {
  label: string
  hint?: string
  icon: LucideIcon
  value?: string | number
  active?: boolean
  onClick?: () => void
  children?: ReactNode
}) {
  const Tag = onClick ? "button" : "span"
  return (
    <Tag
      type={onClick ? "button" : undefined}
      className="pipeline-step"
      data-active={active || undefined}
      title={hint ? label + " · " + hint : label}
      aria-current={active ? "step" : undefined}
      aria-label={label + " " + (value ?? "载入中")}
      onClick={onClick}
    >
      <Icon aria-hidden className="pipeline-icon size-4" />
      {children}
      <strong className="text-sm font-semibold tabular-nums">
        {value ?? <Skeleton className="h-3.5 w-4" />}
      </strong>
      <span className="pipeline-label text-xs text-muted-foreground">{label}</span>
    </Tag>
  )
}

export function PipelineStrip() {
  const wb = useWorkbench()
  const board = wb.view === "board"
  const scope = board ? wb.boardFilter : wb.space
  const q = useResource<Pipeline>("/pipeline?space=" + encodeURIComponent(scope))
  const p = q.data
  const pct = Math.round((p?.progress ?? 0) * 100)
  return (
    <div
      className="ml-auto flex min-w-0 items-center gap-1 overflow-x-auto"
      aria-label="工作台统计"
    >
      {q.error ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="text-destructive"
          onClick={() => void q.refetch()}
        >
          重试加载统计
        </Button>
      ) : (
        <>
          <Step icon={BriefcaseBusiness} label="项目" value={p?.projects} />
          <Step
            icon={Lightbulb}
            label="议题"
            active={!board}
            value={p && p.topics.open + p.topics.snoozed}
            hint={
              p && `开放 ${p.topics.open} · 冻结 ${p.topics.snoozed} · 已汇聚 ${p.topics.merged}`
            }
            onClick={() => wb.focusCanvas({ kind: "topic" })}
          />
          <Step
            icon={ClipboardList}
            label="需求"
            active={!board}
            value={p?.requirements.open}
            hint={p && `开放 ${p.requirements.open} · 已完结 ${p.requirements.completed}`}
            onClick={() => wb.focusCanvas({ kind: "requirement" })}
          />
          <Step
            icon={ListChecks}
            label="任务"
            active={board}
            value={p?.tasks.active}
            hint={p && `进行中 ${p.tasks.active} · 已完成 ${p.tasks.completed}`}
            onClick={() => wb.setView("board")}
          />
          <Step
            icon={Gauge}
            label="执行进度"
            active={board}
            value={p && pct + "%"}
            onClick={() => wb.setView("board")}
          >
            <span className="pipeline-bar h-1 w-16 overflow-hidden rounded-full bg-muted">
              <span className="block h-full bg-brand" style={{ width: pct + "%" }} />
            </span>
            <svg className="pipeline-ring" viewBox="0 0 18 18" aria-hidden>
              <circle cx="9" cy="9" r="7" strokeWidth="2" stroke="var(--muted)" fill="none" />
              <circle
                cx="9"
                cy="9"
                r="7"
                strokeWidth="2"
                stroke="var(--brand)"
                fill="none"
                pathLength="100"
                strokeDasharray={pct + " 100"}
                transform="rotate(-90 9 9)"
              />
            </svg>
          </Step>
        </>
      )}
    </div>
  )
}
