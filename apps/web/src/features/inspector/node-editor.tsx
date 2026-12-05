import { ArrowUpRight, Check, Plus, Snowflake } from "lucide-react"
import { kindNames, type Detail } from "@remy/shared"
import { act, write } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { FrameFooter, FramePanel } from "@/components/reui/frame"
import { Badge } from "@/components/reui/badge"
import { Alert, AlertAction, AlertTitle } from "@/components/reui/alert"
import { Dot, relativeTime, usePrompt } from "@/components/common"
import { useChildTask } from "@/components/use-child-task"
import { StageBadge } from "@/components/node-meta"
import { BodyEditor } from "./body-editor"
import { LineageBreadcrumb } from "./lineage-breadcrumb"
import { SourceList } from "./task-process-card"
import {
  InspectorHeader,
  InspectorTitle,
  Scroll,
  type InspectorActions,
} from "./inspector-parts"

export function NodeEditor({ d, p }: { d: Detail; p: InspectorActions }) {
  const ask = usePrompt()
  const n = d.node
  const add = useChildTask(n.id)
  const isRequirement = n.nodeKind === "requirement"
  const done = d.children.filter((c) => c.stage === "completed").length
  const complete = () =>
    act(async () => {
      if (
        await ask({
          title: "完结需求及其来源？",
          description:
            "将同步完结此需求和 " + d.sourceCount + " 条合并来源提案。",
          confirm: true,
          submit: "确认完结",
        })
      )
        await write("/requirements/" + n.id + "/complete", "POST", {})
    })
  return (
    <>
      <InspectorHeader
        p={p}
        node={n}
        badge={
          <Badge variant={isRequirement ? "primary-light" : "outline"}>
            {kindNames[n.nodeKind]}
          </Badge>
        }
      >
        <LineageBreadcrumb
          projectName={n.projectName}
          trail={[]}
          current={n.title}
          open={p.open}
        />
        <InspectorTitle
          title={n.title}
          meta={
            <>
              {n.status === "snoozed" && <Badge variant="info-light">已冻结</Badge>}
              {n.status === "merged" && <Badge variant="primary-light">已汇聚</Badge>}
              {n.status === "completed" && (
                <Badge variant="success-light">已完结</Badge>
              )}
              {isRequirement && (
                <span className="tabular-nums">
                  子 Task {done}/{d.children.length}
                </span>
              )}
              {isRequirement && <Dot />}
              <span>更新于 {relativeTime(n.updatedAt)}</span>
            </>
          }
        />
      </InspectorHeader>
      <FramePanel className="flex min-h-0 flex-1 flex-col">
        <Scroll>
          {isRequirement && (
            <div className="flex flex-col gap-3">
              <SourceList sources={d.sources} label="合并" open={p.open} />
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-muted-foreground">子 Task</span>
                  <span className="text-muted-foreground tabular-nums">
                    {done}/{d.children.length}
                  </span>
                </div>
                <Progress
                  value={
                    d.children.length
                      ? Math.round((done / d.children.length) * 100)
                      : 0
                  }
                  aria-label="子 Task 完成度"
                  className="gap-0 [&_[data-slot=progress-indicator]]:bg-brand"
                />
                {d.children.length > 0 ? (
                  <div className="-mx-2 flex flex-col">
                    {d.children.map((c) => (
                      <Button
                        key={c.id}
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="justify-start"
                        onClick={() => p.open(c)}
                      >
                        <span className="min-w-0 flex-1 truncate text-left">
                          {c.title}
                        </span>
                        <StageBadge stage={c.stage} />
                      </Button>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    还没有子 Task，从下方派生第一条。
                  </p>
                )}
              </div>
              {d.canComplete && (
                <Alert variant="success">
                  <Check />
                  <AlertTitle>全部子 Task 已完成</AlertTitle>
                  <AlertAction>
                    <Button type="button" size="xs" variant="outline" onClick={complete}>
                      完结需求
                    </Button>
                  </AlertAction>
                </Alert>
              )}
            </div>
          )}
          <BodyEditor n={n} />
        </Scroll>
      </FramePanel>
      {(isRequirement || n.status === "snoozed") && (
        <FrameFooter className="flex-row justify-end gap-2">
          {n.status === "snoozed" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                void act(() =>
                  write("/evolution/unfreeze", "POST", { nodeIds: [n.id] }),
                )
              }
            >
              <Snowflake />
              解冻
            </Button>
          )}
          {isRequirement && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => p.mini(n.id)}
            >
              执行浮窗
              <ArrowUpRight data-icon="inline-end" />
            </Button>
          )}
          {isRequirement && n.status === "open" && (
            <Button type="button" size="sm" onClick={add}>
              <Plus />
              新增子 Task
            </Button>
          )}
        </FrameFooter>
      )}
    </>
  )
}
