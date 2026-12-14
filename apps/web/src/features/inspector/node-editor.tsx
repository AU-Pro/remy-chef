import { Check } from "lucide-react"
import { NewTaskIcon } from "@/components/scenes/rubber-hose-icons"
import { type Detail } from "@remy/shared"
import { act, write } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Alert, AlertAction, AlertTitle } from "@/components/reui/alert"
import { usePrompt } from "@/components/common"
import { useChildTask } from "@/components/use-child-task"
import { StageBadge } from "@/components/node-meta"
import { SourceList } from "./task-process-card"
import type { InspectorActions } from "./inspector-parts"

export function RequirementTools({ d, p }: { d: Detail; p: InspectorActions }) {
  const ask = usePrompt()
  const n = d.node
  const add = useChildTask(n.id)
  const done = d.children.filter((c) => c.stage === "completed").length
  const complete = () =>
    act(async () => {
      if (
        await ask({
          title: "完结需求及其来源？",
          description: "将同步完结此需求和 " + d.sourceCount + " 条合并来源提案。",
          confirm: true,
          submit: "确认完结",
        })
      )
        await write("/requirements/" + n.id + "/complete", "POST", {})
    })
  return (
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
          value={d.children.length ? Math.round((done / d.children.length) * 100) : 0}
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
                <span className="min-w-0 flex-1 truncate text-left">{c.title}</span>
                <StageBadge stage={c.stage} />
              </Button>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">还没有子 Task，从下方派生第一条。</p>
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

      {n.status === "open" && (
        <Button type="button" size="sm" onClick={add}>
          <NewTaskIcon />
          新增子 Task
        </Button>
      )}
    </div>
  )
}
