import { useMutation } from "@tanstack/react-query"
import { ArrowRight, Check, ChevronRight, GitMerge, History, RotateCcw, TriangleAlert } from "lucide-react"
import { stageNames, stages, type Detail, type Process, type StageReport, type TaskExecution, type WorkNode } from "@remy/shared"
import { refresh, useResource, write } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Separator } from "@/components/ui/separator"
import { Frame, FramePanel } from "@/components/reui/frame"
import { Badge } from "@/components/reui/badge"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/reui/alert"
import {
  Timeline,
  TimelineContent,
  TimelineDate,
  TimelineHeader,
  TimelineIndicator,
  TimelineItem,
  TimelineSeparator,
  TimelineTitle,
} from "@/components/reui/timeline"
import { relativeTime, usePrompt } from "@/components/common"
import { StageStepper } from "./stage-stepper"
import { pendingRequired } from "./execution"

export const eventLabels: Record<string, string> = {
  "stage.entered": "开始执行",
  "stage.batch_ready": "批次已交付",
  "stage.passed": "阶段推进",
  "stage.returned": "退回规划",
  "stage.complete": "直接完成",
  "stage.accept": "人工验收通过",
  "t3.dispatch": "Remy → T3 · 派发任务",
  "t3.retry": "Remy → T3 · 重试派发",
  "t3.send": "Remy → T3 · 续发消息",
  "t3.bound": "T3 → Remy · 已关联会话",
  "t3.synced": "T3 → Remy · 已同步",
  "t3.stale": "T3 → Remy · 同步中断",
  "t3.stage_pending": "T3 → Remy · 阶段待同步",
  "t3.error": "T3 → Remy · 派发未确认",
  "cryo.reminder": "冷藏室提醒",
  "board.moved": "调整看板位置",
  "node.edited": "更新内容",
  "node.archived": "归档",
  "node.frozen": "冻结节点",
  "node.thawed": "解冻节点",
  "requirement.completed": "需求完结",
  "draft.converted": "来自 草稿簿",
  derive: "派生子项",
  reference: "添加引用",
}

export function SourceList({
  sources,
  label,
  open,
}: {
  sources: WorkNode[]
  label: string
  open: (n: WorkNode) => void
}) {
  if (!sources.length) return null
  return (
    <Collapsible className="flex flex-col gap-1">
      <CollapsibleTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="group/trigger -ml-2 self-start"
          />
        }
      >
        <ChevronRight className="transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-[panel-open]/trigger:rotate-90 motion-reduce:transition-none" />
        <span className="tabular-nums">
          {label} {sources.length} 条来源
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col">
        {sources.map((k) => (
          <Button
            key={k.id}
            type="button"
            size="sm"
            variant="ghost"
            disabled={!!k.archivedAt}
            className="justify-start"
            onClick={() => open(k)}
          >
            <GitMerge />
            <span className="truncate">
              {k.title}
              {k.archivedAt ? "（已归档）" : ""}
            </span>
          </Button>
        ))}
      </CollapsibleContent>
    </Collapsible>
  )
}

function ParentProgress({
  parent,
  canComplete,
  open,
}: {
  parent: WorkNode
  canComplete: boolean
  open: (n: WorkNode) => void
}) {
  const q = useResource<Detail>("/nodes/" + parent.id, {
    enabled: !parent.archivedAt,
  })
  const children = q.data?.children ?? []
  const done = children.filter((c) => c.stage === "completed").length
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-xs">
        <span className="text-muted-foreground">所属需求</span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!!parent.archivedAt}
          className="min-w-0 truncate"
          onClick={() => open(parent)}
        >
          {parent.title}
          {parent.archivedAt ? "（已归档）" : ""}
        </Button>
        {q.data && (
          <span className="ml-auto text-muted-foreground tabular-nums">
            {done}/{children.length}
          </span>
        )}
      </div>
      {q.data && (
        <Progress
          value={children.length ? Math.round((done / children.length) * 100) : 0}
          aria-label="需求完成度"
          className="gap-0 [&_[data-slot=progress-indicator]]:bg-brand"
        />
      )}
      {canComplete && !parent.archivedAt && (
        <Alert variant="success">
          <Check />
          <AlertTitle>全部子 Task 已完成</AlertTitle>
          <AlertAction>
            <Button type="button" size="xs" variant="outline" onClick={() => open(parent)}>
              查看需求
            </Button>
          </AlertAction>
        </Alert>
      )}
    </div>
  )
}

export function TaskStages({ d, execution }: { d: Process; execution: TaskExecution }) {
  const ask = usePrompt()
  const main = d.mainStream
  const stage = main.stage
  const step = stages.indexOf(stage) + 1
  const next = stages[step]
  const returns = d.history.filter((h) => h.action === "returned").length
  const pending = execution.streams.filter(pendingRequired)
  const frozen = d.node.status === "snoozed"
  const change = useMutation({
    mutationFn: async (action: "advance" | "return" | "accept" | "complete") => {
      let reason: string | undefined
      if (action === "complete" && !(await ask({
        title: "直接完成此 Task？",
        description: "只记录本次完成，不补记中间阶段或人工验收。需求由你另行完结。",
        confirm: true,
        submit: "直接完成",
      }))) return
      if (action === "return") {
        const form = await ask({
          title: "退回 Plan",
          description: "保留本轮记录，并在下一轮重新规划。",
          fields: [{ key: "reason", label: "退回原因", long: true }],
          submit: "退回",
        })
        if (!form) return
        reason = form.reason
      }
      if (
        action === "accept" &&
        !(await ask({
          title: "确认通过人工验收？",
          description: "此 Task 将标记为已完成。需求由你另行完结。",
          confirm: true,
          submit: "验收通过",
        }))
      )
        return
      await write("/streams/" + main.id + "/stage", "POST", {
        action,
        reason,
        expectedStageRevision: main.stageRevision,
      })
    },
    onError: () => refresh(),
  })
  const disabled = frozen || change.isPending
  const blocked = pending.length > 0 && (stage === "testing" || stage === "human_accept")
  return (
    <div className="flex min-w-0 shrink-0 flex-col gap-4">
      <Frame spacing="sm">
        <FramePanel className="flex flex-col gap-4">
          <div className="flex items-center gap-3" aria-live="polite">
            <img className="rh-art shrink-0" width={48} height={48} alt=""
              src={"/scenes/stage/" + stage + ".png"} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                <span>主线</span>
                <span>第 {main.roundNo} 轮</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <strong className="text-lg leading-tight font-semibold tracking-tight">
                  <span className="sr-only">当前阶段</span>{stageNames[stage]}
                </strong>
                <span className="text-xs text-muted-foreground tabular-nums">{step} / {stages.length}</span>
              </div>
            </div>
          </div>
          <Progress value={step} max={stages.length} aria-label="主线阶段进度"
            aria-valuetext={"第 " + step + " 步，共 " + stages.length + " 步"} />
          {frozen && <p className="text-xs text-muted-foreground">请先解冻 Task，再继续执行。</p>}
          {pending.length > 0 && (
            <Alert variant="warning">
              <TriangleAlert />
              <AlertTitle>还有 {pending.length} 个必需批次待交付</AlertTitle>
              <AlertDescription className="min-w-0 wrap-anywhere">
                <span>在「T3 批次」查看「{pending[0].title}」{pending.length > 1 ? "等批次" : ""}。</span>
                <span>全部交付并通过主线整合测试后，才能人工验收。</span>
              </AlertDescription>
            </Alert>
          )}
          {stage === "testing" && !pending.length && execution.streams.length > 1 && (
            <p className="text-xs text-muted-foreground">请确认主线整合测试已通过，再推进至人工验收。</p>
          )}
          {change.error && (
            <Alert variant="destructive">
              <AlertTitle>未能更新阶段</AlertTitle>
              <AlertDescription>{change.error.message}，请核对后重试。</AlertDescription>
            </Alert>
          )}
          {stage === "human_accept" ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => change.mutate("return")}>
                <RotateCcw />
                退回 Plan
              </Button>
              <Button type="button" size="sm" className="flex-1" disabled={disabled || blocked} onClick={() => change.mutate("accept")}>
                <Check />
                人工验收
              </Button>
            </div>
          ) : next && (
            <Button type="button" size="sm" disabled={disabled || blocked} onClick={() => change.mutate("advance")}>
              推进至{stageNames[next]}
              <ArrowRight data-icon="inline-end" />
            </Button>
          )}
          {next && (
            <Button type="button" size="sm" variant="outline"
              disabled={disabled || pending.length > 0} onClick={() => change.mutate("complete")}>
              <Check />直接完成
            </Button>
          )}
        </FramePanel>
      </Frame>
      <StageStepper d={d} />
      <Separator />
      <Collapsible className="flex flex-col gap-2">
        <CollapsibleTrigger
          render={<Button type="button" variant="ghost" size="sm" className="group/history justify-start" />}
        >
          <History />
          轮次历史
          <span className="text-xs text-muted-foreground tabular-nums">{d.history.length} 条</span>
          {returns > 0 && <Badge variant="outline">退回 {returns} 次</Badge>}
          <ChevronRight className="ml-auto transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-[panel-open]/history:rotate-90 motion-reduce:transition-none" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          {d.history.length ? (
            <ol aria-label="轮次历史" tabIndex={0}
              className="max-h-[32dvh] divide-y overflow-auto overscroll-contain px-2 focus-visible:outline-ring">
              {[...d.history].reverse().map((h) => (
                <li key={h.stageRevision} className="flex min-w-0 flex-col gap-1 py-2">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                    第 {h.roundNo} 轮
                    <span>版本 {h.stageRevision}</span>
                    <time className="ml-auto" dateTime={h.createdAt} title={new Date(h.createdAt).toLocaleString("zh-CN")}>
                      {relativeTime(h.createdAt)}
                    </time>
                  </div>
                  <div className="flex items-center gap-1 font-medium">
                    {h.fromStage && <>{stageNames[h.fromStage]}<ArrowRight aria-hidden className="size-4 text-muted-foreground" /></>}
                    {stageNames[h.toStage]}
                    {h.action === "returned" && <Badge variant="warning-light">退回</Badge>}
                  </div>
                  {h.summary && <p className="leading-relaxed whitespace-pre-wrap wrap-anywhere">{h.summary}</p>}
                </li>
              ))}
            </ol>
          ) : <p className="text-xs text-muted-foreground">推进阶段后可在这里查看记录。</p>}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

export function TaskHistory({ d, open, execution }: {
  d: Process
  open: (node: WorkNode) => void
  execution: TaskExecution
}) {
  return (
    <>
      {d.parent && (
        <ParentProgress parent={d.parent} canComplete={d.parentCanComplete} open={open} />
      )}
      <SourceList sources={d.sources} label="追溯" open={open} />
      <Timeline value={d.events.length}>
        {d.events.map((e, i) => {
          const payload = JSON.parse(e.payloadJson)
          const report: StageReport | undefined = payload.report
          const stream = execution.streams.find((s) => s.id === report?.streamId)
          return (
            <TimelineItem step={i + 1} key={e.id}>
              <TimelineHeader>
                <TimelineSeparator />
                <TimelineDate>{new Date(e.occurredAt).toLocaleString("zh-CN")}</TimelineDate>
                <TimelineTitle>
                  {report && "T3 → Remy · "}
                  {e.type === "stage.entered" && payload.origin ? "导入历史进度" : eventLabels[e.type] ?? e.type}
                  {payload.to && e.type !== "stage.batch_ready" ? " · " + stageNames[payload.to as keyof typeof stageNames] : ""}
                </TimelineTitle>
                <TimelineIndicator />
              </TimelineHeader>
              <TimelineContent className="flex flex-col gap-1 wrap-anywhere">
                {report && (
                  <span className="text-xs">
                    {stream?.kind === "batch" ? stream.title : "主线"} · 第 {report.roundNo} 轮
                  </span>
                )}
                {payload.summary ?? payload.message ?? payload.dispatchCode ?? payload.status ?? "本机记录"}
                {payload.baseRef && <span className="text-xs">工作树起点 · {payload.baseRef}</span>}
                {report?.evidence != null && (
                  <div className="flex flex-col gap-1">
                    <span className="text-xs font-medium">交付证据</span>
                    <pre className="text-xs whitespace-pre-wrap text-foreground">
                      {typeof report.evidence === "string" ? report.evidence : JSON.stringify(report.evidence, null, 2)}
                    </pre>
                  </div>
                )}
              </TimelineContent>
            </TimelineItem>
          )
        })}
      </Timeline>
    </>
  )
}
