import {
  ArrowRight,
  Check,
  ChevronRight,
  GitMerge,
  Info,
  RotateCcw,
} from "lucide-react"
import {
  stageNames,
  stages,
  type Detail,
  type Process,
  type WorkNode,
} from "@remy/shared"
import { act, useResource, write } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Progress } from "@/components/ui/progress"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { FrameFooter, FramePanel } from "@/components/reui/frame"
import { Badge } from "@/components/reui/badge"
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
import { Dot, relativeTime, usePrompt } from "@/components/common"
import { StageBadge } from "@/components/node-meta"
import { CardColorPicker } from "@/features/board/card-color-picker"
import { BodyEditor } from "./body-editor"
import { LineageBreadcrumb } from "./lineage-breadcrumb"
import { StageStepper } from "./stage-stepper"
import {
  InspectorHeader,
  InspectorTitle,
  Scroll,
  type InspectorActions,
} from "./inspector-parts"

export const eventLabels: Record<string, string> = {
  "stage.entered": "进入主线",
  "stage.passed": "阶段推进",
  "stage.returned": "退回规划",
  "stage.accept": "人工验收通过",
  "node.edited": "更新内容",
  "node.archived": "归档",
  "node.frozen": "冻结节点",
  "node.thawed": "解冻节点",
  "requirement.completed": "需求完结",
  "draft.converted": "来自 MD 写入板",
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
        <span className="min-w-0 truncate font-medium">
          {parent.title}
          {parent.archivedAt ? "（已归档）" : ""}
        </span>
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

export function TaskProcessCard({ d, p }: { d: Process; p: InspectorActions }) {
  const ask = usePrompt()
  const n = d.node
  const stage = n.stage!
  const next = stages[stages.indexOf(stage) + 1]
  const change = (action: "advance" | "return" | "accept") =>
    act(async () => {
      let reason: string | undefined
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
      await write("/streams/" + n.streamId + "/stage", "POST", {
        action,
        reason,
        expectedStageRevision: n.stageRevision,
      })
    })
  const origin = d.parent ? d.sources[0] : (d.sources[0] ?? null)
  return (
    <>
      <InspectorHeader
        p={p}
        node={n}
        badge={<Badge variant="primary-light">Task process</Badge>}
      >
        <LineageBreadcrumb
          projectName={n.projectName}
          trail={[origin, d.parent]}
          current={n.title}
          open={p.open}
        />
        <InspectorTitle
          title={n.title}
          meta={
            <>
              <StageBadge stage={stage} />
              <span className="tabular-nums">第 {n.roundNo} 轮</span>
              <Dot />
              <span>最近进展 {relativeTime(n.lastProgressAt)}</span>
            </>
          }
        />
      </InspectorHeader>
      <FramePanel className="flex min-h-0 flex-1 flex-col">
        <Tabs defaultValue="body" className="min-h-0 flex-1 gap-3">
          <TabsList className="w-full">
            <TabsTrigger value="body">概览 &amp; MD</TabsTrigger>
            <TabsTrigger value="stage">执行流水线</TabsTrigger>
            <TabsTrigger value="log">流转日志</TabsTrigger>
          </TabsList>
          <TabsContent value="body" className="flex min-h-0 flex-col">
            <Scroll>
              {(d.sources.length > 0 || d.parent) && (
                <div className="flex flex-col gap-2">
                  {d.parent && (
                    <ParentProgress
                      parent={d.parent}
                      canComplete={d.parentCanComplete}
                      open={p.open}
                    />
                  )}
                  <SourceList sources={d.sources} label="追溯" open={p.open} />
                </div>
              )}
              <CardColorPicker n={n} />
              <BodyEditor n={n} />
            </Scroll>
          </TabsContent>
          <TabsContent value="stage" className="flex min-h-0 flex-col">
            <Scroll>
              <StageStepper d={d} />
              <div className="flex flex-col gap-3">
                <span className="text-xs font-medium text-muted-foreground">
                  轮次历史
                </span>
                {d.history.length ? (
                  <Timeline value={d.history.length}>
                    {d.history.map((h, i) => (
                      <TimelineItem step={i + 1} key={h.stageRevision}>
                        <TimelineHeader>
                          <TimelineSeparator />
                          <TimelineDate className="tabular-nums">
                            第 {h.roundNo} 轮 · {relativeTime(h.createdAt)}
                          </TimelineDate>
                          <TimelineTitle>
                            {h.fromStage ? stageNames[h.fromStage] + " → " : ""}
                            {stageNames[h.toStage]}
                          </TimelineTitle>
                          <TimelineIndicator />
                        </TimelineHeader>
                        {h.summary && <TimelineContent>{h.summary}</TimelineContent>}
                      </TimelineItem>
                    ))}
                  </Timeline>
                ) : (
                  <p className="text-xs text-muted-foreground">还没有阶段流转。</p>
                )}
              </div>
              <Alert variant="info">
                <Info />
                <AlertDescription className="text-foreground">
                  Phase 3 接入 T3 执行记录
                </AlertDescription>
              </Alert>
            </Scroll>
          </TabsContent>
          <TabsContent value="log" className="flex min-h-0 flex-col">
            <Scroll>
              <Timeline value={d.events.length}>
                {d.events.map((e, i) => {
                  const payload = JSON.parse(e.payloadJson)
                  return (
                    <TimelineItem step={i + 1} key={e.id}>
                      <TimelineHeader>
                        <TimelineSeparator />
                        <TimelineDate>
                          {new Date(e.occurredAt).toLocaleString("zh-CN")}
                        </TimelineDate>
                        <TimelineTitle>
                          {eventLabels[e.type] ?? e.type}
                          {payload.to
                            ? " · " + stageNames[payload.to as keyof typeof stageNames]
                            : ""}
                        </TimelineTitle>
                        <TimelineIndicator />
                      </TimelineHeader>
                      <TimelineContent>{payload.summary ?? "本机记录"}</TimelineContent>
                    </TimelineItem>
                  )
                })}
              </Timeline>
            </Scroll>
          </TabsContent>
        </Tabs>
      </FramePanel>
      {stage !== "completed" && (
        <FrameFooter className="flex-row justify-end gap-2">
          {stage === "human_accept" ? (
            <>
              <Button type="button" size="sm" variant="outline" onClick={() => change("return")}>
                <RotateCcw />
                退回 Plan
              </Button>
              <Button type="button" size="sm" onClick={() => change("accept")}>
                <Check />
                人工验收
              </Button>
            </>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={n.status === "snoozed"}
              onClick={() => change("advance")}
            >
              推进至{stageNames[next]}
              <ArrowRight data-icon="inline-end" />
            </Button>
          )}
        </FrameFooter>
      )}
    </>
  )
}
