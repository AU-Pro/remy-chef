import { useRef, useState } from "react"
import { Tabs } from "@base-ui/react/tabs"
import { History, ListChecks, MessagesSquare, RefreshCw, X } from "lucide-react"
import type { Process, WorkNode } from "@remy/shared"
import { useNarrow, useWorkbench } from "@/app/workbench-state"
import { Blank, Failure, Loading, PromptProvider } from "@/components/common"
import { IconTile } from "@/components/reui/icon-tile"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useResource } from "@/lib/api"
import { useExecution } from "./execution"
import { TaskBatches } from "./task-batches"
import { TaskHistory, TaskStages } from "./task-process-card"
import type { LogRequest } from "./task-log"

const sections = [
  {
    id: "stages", label: "执行阶段", description: "推进主线，查看轮次历史",
    Icon: ListChecks, tone: "text-(--board-tone-primary-title)",
  },
  {
    id: "batches", label: "T3 批次", description: "管理批次，查看对话",
    Icon: MessagesSquare, tone: "text-(--board-tone-info-title)",
  },
  {
    id: "history", label: "流转日志／追溯", description: "查看来源和交付证据",
    Icon: History, tone: "text-(--board-tone-success-title)",
  },
] as const

export default function TaskLogDialog({ request, onClosed }: { request: LogRequest; onClosed: () => void }) {
  const { id, title, trigger } = request
  const { openInspector } = useWorkbench()
  const narrow = useNarrow()
  const [open, setOpen] = useState(true)
  const [upstream, setUpstream] = useState<WorkNode>()
  const initialTab = useRef<HTMLButtonElement>(null)
  const process = useResource<Process>("/tasks/" + id + "/process")
  const snapshot = useExecution(id)
  const label = process.data?.node.title ?? title

  function finalFocus() {
    if (trigger.isConnected) return trigger
    const task = CSS.escape(id)
    return document.querySelector<HTMLButtonElement>(`button[data-log-task="${task}"]`)
      ?? document.querySelector<HTMLButtonElement>(`[data-value="${task}"] button.task-title`)
  }
  function showUpstream(node: WorkNode) {
    setUpstream(node)
    setOpen(false)
  }

  function content(section: typeof sections[number]["id"]) {
    if (process.error) return <Failure error={process.error} retry={process.refetch} />
    if (snapshot.error) return <Failure error={snapshot.error} retry={snapshot.refetch} />
    const d = process.data
    const execution = snapshot.data
    if (!d || !execution) return <Loading label="正在读取执行日志" />
    if (section === "stages") return <TaskStages d={d} execution={execution} />
    if (section === "batches") return <TaskBatches task={d.node} execution={execution} />
    if (!d.events.length && !d.parent && !d.sources.length) {
      return <Blank title="暂无流转记录" description="任务有新进展后，刷新即可查看。"
        mascot={false} action="刷新" actionIcon={<RefreshCw aria-hidden />} onClick={() => void process.refetch()} />
    }
    return <TaskHistory d={d} open={showUpstream} execution={execution} />
  }

  return (
    <Dialog open={open} onOpenChange={setOpen} onOpenChangeComplete={(shown) => {
      if (shown) return
      onClosed()
      if (upstream) openInspector(upstream, finalFocus())
    }}>
      <DialogContent size="lg" className="max-w-[60rem]!" initialFocus={initialTab} finalFocus={finalFocus} showCloseButton={false}>
        <DialogHeader className="gap-1">
          <DialogTitle>执行日志</DialogTitle>
          <DialogDescription className="mr-8 line-clamp-2 wrap-anywhere" title={label}>{label}</DialogDescription>
          <DialogClose render={<Button type="button" variant="ghost" size="icon-sm"
            aria-label="关闭执行日志" className="absolute top-2 right-2" />}>
            <X aria-hidden />
          </DialogClose>
        </DialogHeader>
        <PromptProvider>
          {/* The installed Tabs wrapper sets a data attribute only. Pass orientation to Base UI for arrow keys. */}
          <Tabs.Root defaultValue="stages" orientation={narrow ? "horizontal" : "vertical"}
            className="group/tabs flex max-h-[680px] min-h-0 min-w-0 flex-col gap-4 border-t pt-4 md:flex-row">
            <TabsList aria-label="执行日志" variant="line"
              className="max-w-full shrink-0 justify-start overflow-x-auto md:w-56 md:gap-2">
              {sections.map(({ id, label, Icon, tone, description }) => (
                <TabsTrigger key={id} value={id} type="button" aria-label={label}
                  ref={id === "stages" ? initialTab : undefined} className="gap-2 md:data-active:bg-muted!">
                  {!narrow && <IconTile aria-hidden variant="soft" size="sm" className={tone}><Icon /></IconTile>}
                  <span className="flex flex-col items-start gap-0.5 md:my-2">
                    {label}
                    <span className="hidden text-xs font-normal text-muted-foreground md:block">{description}</span>
                  </span>
                </TabsTrigger>
              ))}
            </TabsList>
            {sections.map(({ id }) => (
              <TabsContent key={id} value={id}
                className="min-h-0 min-w-0 overflow-y-auto overscroll-contain focus-visible:outline-ring data-[ending-style]:hidden md:border-l md:[scrollbar-gutter:stable]">
                <div className="flex min-h-[min(65dvh,520px)] min-w-0 flex-col gap-4 px-1 md:pl-5">
                  {content(id)}
                </div>
              </TabsContent>
            ))}
          </Tabs.Root>
        </PromptProvider>
      </DialogContent>
    </Dialog>
  )
}
