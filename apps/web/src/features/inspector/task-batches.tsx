import { useState } from "react"
import { useMutation } from "@tanstack/react-query"
import { GitBranch, Plus, RefreshCw } from "lucide-react"
import { toast } from "sonner"
import {
  stageNames,
  stages,
  type ExecutionStream,
  type Project,
  type StageCommand,
  type T3Link,
  type TaskExecution,
  type WorkNode,
} from "@remy/shared"
import { useWorkbench } from "@/app/workbench-state"
import { relativeTime, usePrompt } from "@/components/common"
import { StageBadge } from "@/components/node-meta"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { ProjectDialog } from "@/features/dock/project-dialog"
import { act, refresh, write } from "@/lib/api"
import { TaskLaunch } from "./task-launch"
import { ThreadContext } from "./thread-context"
import { OpenThread, pendingRequired, ThreadStatus } from "./execution"

type StreamProps = {
  task: WorkNode
  stream: ExecutionStream
  project?: Project
  link?: T3Link
}

type StreamCommand =
  | { action: "stage"; body: StageCommand }
  | { action: "sync"; body: Record<string, never> }

function StreamRow({ task, stream, project, link, latest }: StreamProps & {
  latest?: TaskExecution["history"][number]
}) {
  const batch = stream.kind === "batch"
  const title = batch ? stream.title : "主线"
  const summary = latest?.action === "entered" ? link?.lastSummary : latest?.summary ?? link?.lastSummary
  const ready = !!stream.handoffReadyAt
  const editable = task.status === "open" && !ready && !stream.cancelledAt
  const gap = link?.syncState === "stage_pending"
  const next = stages[stages.indexOf(stream.stage) + 1]
  const command = useMutation({
    mutationFn: async ({ action, body }: StreamCommand) => {
      await write("/streams/" + stream.id + "/" + action, "POST", body)
    },
    onError: (error) => {
      toast.error(error.message)
      return refresh()
    },
  })
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2 wrap-anywhere">
      <Separator />
      <div className="flex flex-wrap items-center gap-1">
        <span className="font-medium">{title}</span>
        {batch && <Badge variant="outline">{stream.required ? "必需" : "可选"}</Badge>}
        {ready ? <Badge variant="success-light">已交付</Badge> : <StageBadge stage={stream.stage} />}
        {link?.t3ThreadId && (
          <ThreadContext taskId={task.id} streamId={stream.id} link={link}
            title={batch ? "批次 · " + title : "主线 · " + task.title} />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {link ? <ThreadStatus link={link} /> : "未派发"}
        <span className="tabular-nums">第 {stream.roundNo} 轮 · 版本 {stream.stageRevision}</span>
        {link?.lastSyncedAt && (
          <time dateTime={link.lastSyncedAt} title={new Date(link.lastSyncedAt).toLocaleString("zh-CN")}>
            上次同步于{relativeTime(link.lastSyncedAt)}
          </time>
        )}
      </div>
      {summary && <p className="whitespace-pre-wrap">{summary}</p>}
      {link && (
        <>
          {gap && <p>本轮运行已结束，尚无阶段回报。请 T3 补报或核实后手动推进。</p>}
          {link.lastError && <p role="status">{link.lastError}</p>}
          {link.dispatchCode && <span className="text-xs text-muted-foreground">派发编号 · {link.dispatchCode}</span>}
          {link.branch && (
            <span className="flex items-center gap-1 text-xs">
              <GitBranch className="size-3.5 shrink-0" />
              {link.branch}
            </span>
          )}
          {link.worktreePath && <code className="text-xs">工作树 · {link.worktreePath}</code>}
          {link.pullRequests.map((url) => (
            <a key={url} href={url} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline">
              {url}
            </a>
          ))}
        </>
      )}
      <div className="flex flex-wrap gap-2">
        {editable && (link || project) && (
          <TaskLaunch taskId={task.id} title={task.title} stream={stream} link={link} disabled={command.isPending} />
        )}
        {link && (
          <>
            <OpenThread href={link.deepLink} />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={command.isPending}
              onClick={() => command.mutate({ action: "sync", body: {} })}
            >
              <RefreshCw />
              {command.isPending && command.variables.action === "sync" ? "同步中…" : "同步"}
            </Button>
          </>
        )}
        {editable && batch && next && next !== "completed" && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={command.isPending}
            onClick={() => command.mutate({
              action: "stage",
              body: { action: "advance", expectedStageRevision: stream.stageRevision },
            })}
          >
            {next === "human_accept" ? "标记已交付" : "推进至" + stageNames[next]}
          </Button>
        )}
      </div>
    </section>
  )
}

export function TaskBatches({ task, execution }: { task: WorkNode; execution: TaskExecution }) {
  const ask = usePrompt()
  const { projects } = useWorkbench()
  const [editing, setEditing] = useState(false)
  const project = projects.find((item) => item.id === task.projectId)
  const configured = project?.localPath?.trim() || project?.t3ProjectId?.trim()
  const streams = execution.streams.filter((stream) => !stream.cancelledAt)
  const pending = streams.filter(pendingRequired)
  const latest = new Map(execution.history.map((entry) => [entry.streamId, entry]))
  function addBatch() {
    return act(async () => {
      const form = await ask({
        title: "新建批次",
        description: "创建后可单独派发。必需批次全部交付，主线整合测试通过后，任务才能进入人工验收。",
        fields: [
          { key: "title", label: "批次名称" },
          { key: "required", label: "验收要求", options: [["yes", "必需"], ["no", "可选"]] },
        ],
        submit: "创建批次",
      })
      if (form) await write("/tasks/" + task.id + "/batches", "POST", {
        title: form.title,
        required: form.required === "yes",
      })
    })
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs">任务进度 · {stageNames[execution.stage]}</span>
        {task.status === "open" && streams[0]?.stage !== "human_accept" && (
          <Button type="button" size="sm" variant="outline" onClick={addBatch}>
            <Plus />
            新建批次
          </Button>
        )}
      </div>
      {pending.length > 0 && <p className="text-xs">还有 {pending.length} 个必需批次待交付，之后请在主线完成整合测试。</p>}
      {task.status === "snoozed" && <p>解冻 Task 后可继续执行。</p>}
      {task.status === "open" && !configured && execution.links.length < streams.length && (
        <Alert variant="info">
          <AlertTitle>{project ? "需要配置 T3 项目" : "此 Task 没有所属项目"}</AlertTitle>
          <AlertDescription>
            {project ? (
              <>
                请填写项目的本机目录或 T3 项目标识。
                <Button type="button" size="sm" variant="outline" onClick={() => setEditing(true)}>
                  编辑项目
                </Button>
              </>
            ) : "如需派发，请在有本机目录或 T3 项目标识的项目下新建 Task。此处仍可手动推进。"}
          </AlertDescription>
        </Alert>
      )}
      {editing && project && <ProjectDialog project={project} onClosed={() => setEditing(false)} />}
      {streams.map((stream) => (
        <StreamRow
          key={stream.id}
          task={task}
          project={configured ? project : undefined}
          stream={stream}
          link={execution.links.find((item) => item.streamId === stream.id)}
          latest={latest.get(stream.id)}
        />
      ))}
    </div>
  )
}
