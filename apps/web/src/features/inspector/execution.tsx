import type { ReactNode } from "react"
import { ArrowUpRight } from "lucide-react"
import type { ExecutionStream, TaskExecution, T3Link } from "@remy/shared"
import { Failure, Loading } from "@/components/common"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import { useResource } from "@/lib/api"

/** Both the hover preview and execution log read Remy's saved snapshot. */
export function useExecution(taskId: string) {
  return useResource<TaskExecution>("/tasks/" + taskId + "/t3")
}

export function ExecutionData({
  taskId,
  children,
}: {
  taskId: string
  children: (execution: TaskExecution) => ReactNode
}) {
  const q = useExecution(taskId)
  if (q.error) return <Failure error={q.error} retry={q.refetch} />
  if (!q.data) return <Loading label="正在读取执行进度" />
  return children(q.data)
}

export function pendingRequired(stream: ExecutionStream) {
  return stream.kind === "batch" && stream.required === 1 && !stream.handoffReadyAt && !stream.cancelledAt
}

export function threadUrl(value?: string | null) {
  return value?.startsWith("t3code://threads/") ? value : null
}

export function OpenThread({ href }: { href?: string | null }) {
  const url = threadUrl(href)
  if (!url) return null
  return (
    <Button nativeButton={false} role="link" render={<a href={url} />} size="sm" variant="outline">
      打开 T3
      <ArrowUpRight data-icon="inline-end" />
    </Button>
  )
}

export function ThreadStatus({ link }: {
  link: Pick<T3Link, "syncState" | "pendingRequestCount" | "status">
}) {
  const variant =
    link.syncState === "error" || link.syncState === "stale"
      ? "destructive-light"
      : link.syncState === "stage_pending" || (link.pendingRequestCount ?? 0) > 0
        ? "warning-light"
        : "info-light"
  return <Badge variant={variant}>{link.status}</Badge>
}
