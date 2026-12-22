import type { ComponentType } from "react"
import { kindIcons } from "@/components/node-meta"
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
}: {
  label: string
  hint?: string
  icon: ComponentType<{ className?: string }>
  value?: string | number
  active?: boolean
  onClick?: () => void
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
      <Icon className="pipeline-icon size-4" />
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
  function focusStat(kind: "topic" | "requirement") {
    const destination = scope === "all" ? wb.space : scope
    if (destination !== wb.space) wb.switchSpace(destination)
    wb.focusCanvas({ kind }, destination)
  }
  return (
    <div
      className="pipeline-stats ml-auto flex min-w-0 items-center gap-1 overflow-x-auto"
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
          <Step
            icon={kindIcons.idea}
            label="议题"
            active={!board}
            value={p && p.topics.open + p.topics.snoozed}
            hint={
              p && `开放 ${p.topics.open} · 冻结 ${p.topics.snoozed} · 已汇聚 ${p.topics.merged}`
            }
            onClick={() => focusStat("topic")}
          />
          <Step
            icon={kindIcons.requirement}
            label="需求"
            active={!board}
            value={p?.requirements.open}
            hint={p && `开放 ${p.requirements.open} · 已完结 ${p.requirements.completed}`}
            onClick={() => focusStat("requirement")}
          />
          <Step
            icon={kindIcons.task}
            label="任务"
            active={board}
            value={p?.tasks.active}
            hint={p && `进行中 ${p.tasks.active} · 已完成 ${p.tasks.completed}`}
            onClick={() => wb.setView("board")}
          />
        </>
      )}
    </div>
  )
}
