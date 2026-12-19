import { useState } from "react"
import { useMutation } from "@tanstack/react-query"
import { Trash2 } from "lucide-react"
import { toast } from "sonner"
import type { Project, ProjectSummary } from "@remy/shared"
import { Failure, Loading } from "@/components/common"
import { Alert, AlertDescription } from "@/components/reui/alert"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { getScratchpad } from "@/features/scratchpad/use-scratchpad"
import { api, client, refreshProjectLists, useResource } from "@/lib/api"
import { drafts } from "@/lib/drafts"
import { cancelProjectUploads } from "@/lib/media"

function counts(summary: ProjectSummary) {
  return `${summary.nodeCount} 张卡片、${summary.draftCount} 份草稿`
}

export function DeleteProject({ project, disabled, onDeleted }: {
  project: Project
  disabled: boolean
  onDeleted: () => void
}) {
  const [open, setOpen] = useState(false)
  const path = "/projects/" + project.id
  const impact = useResource<ProjectSummary>(path + "/impact", { enabled: open })
  const remove = useMutation({
    mutationFn: async () => {
      cancelProjectUploads(project.id)
      await drafts.flushProject(project.id)
      await getScratchpad().flushProject(project.id)
      await api(path, "DELETE")
    },
    onSuccess: () => {
      setOpen(false)
      onDeleted()
      client.setQueryData<Project[]>(["/projects"], (list) => list?.filter((p) => p.id !== project.id))
      void refreshProjectLists()
      toast.success("项目已删除，可从「项目操作」恢复")
    },
  })
  return (
    <AlertDialog open={open} onOpenChange={(next) => {
      if (remove.isPending) return
      if (next) remove.reset()
      setOpen(next)
    }}>
      <AlertDialogTrigger render={
        <Button type="button" size="sm" variant="destructive-ghost" className="sm:mr-auto" disabled={disabled} />
      }>
        <Trash2 aria-hidden />删除项目
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">删除「{impact.data?.name ?? project.name}」？</AlertDialogTitle>
          <AlertDialogDescription>
            {impact.data && <>将隐藏 {counts(impact.data)}，可在「项目操作」→「已删除项目」恢复。</>}
            本机文件和 T3 会话都会保留，正在运行的 T3 任务不会停止。
          </AlertDialogDescription>
        </AlertDialogHeader>
        {impact.error ? <Failure error={impact.error} retry={impact.refetch} /> : !impact.data && (
          <div role="status" aria-label="正在统计卡片和草稿"><Skeleton className="h-5 w-2/3" /></div>
        )}
        {remove.error && (
          <Alert variant="destructive" role="status"><AlertDescription>{remove.error.message}</AlertDescription></Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel type="button" size="sm" disabled={remove.isPending}>取消</AlertDialogCancel>
          <AlertDialogAction type="button" size="sm" variant="destructive"
            disabled={!impact.isSuccess || impact.isFetching || remove.isPending}
            onClick={() => remove.mutate()}>
            {remove.isPending ? "删除中…" : remove.error ? "重试删除" : "确认删除"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function DeletedProjectsDialog({ onClosed }: { onClosed: () => void }) {
  const [open, setOpen] = useState(true)
  const list = useResource<ProjectSummary[]>("/projects/archived")
  const restore = useMutation({
    mutationFn: (project: ProjectSummary) => api("/projects/" + project.id + "/restore", "POST"),
    onSuccess: async (_, project) => {
      client.setQueryData<ProjectSummary[]>(["/projects/archived"], (items) => items?.filter((p) => p.id !== project.id))
      await refreshProjectLists()
      toast.success("已恢复「" + project.name + "」")
    },
  })
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!restore.isPending) setOpen(next) }}
      onOpenChangeComplete={(shown) => { if (!shown) onClosed() }}>
      <DialogContent showCloseButton={!restore.isPending}>
        <DialogHeader>
          <DialogTitle>已删除项目</DialogTitle>
          <DialogDescription>恢复后，可在「工作空间」切换到原项目。</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain">
          {list.error ? <Failure error={list.error} retry={list.refetch} />
            : !list.data ? <Loading label="正在载入已删除项目" />
            : !list.data.length ? (
              <div className="flex flex-col items-center gap-3">
                <p className="text-muted-foreground">暂无已删除项目</p>
                <DialogClose render={<Button type="button" size="sm" variant="outline" />}>返回工作台</DialogClose>
              </div>
            ) : list.data.map((item) => {
              const current = restore.variables?.id === item.id
              return (
                <div key={item.id} className="flex flex-col gap-2">
                  <div className="flex items-center gap-2">
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <strong className="font-medium wrap-anywhere">{item.name}</strong>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {counts(item)} · {new Date(item.archivedAt!).toLocaleString()} 删除
                      </span>
                    </div>
                    <Button type="button" size="sm" variant="outline" disabled={restore.isPending}
                      onClick={() => restore.mutate(item)}
                      aria-label={(current && restore.error ? "重试恢复" : "恢复") + "「" + item.name + "」"}>
                      {current && restore.isPending ? "恢复中…" : current && restore.error ? "重试恢复" : "恢复"}
                    </Button>
                  </div>
                  {current && restore.error && (
                    <Alert variant="destructive" role="status">
                      <AlertDescription>{restore.error.message}</AlertDescription>
                    </Alert>
                  )}
                </div>
              )
            })}
        </div>
      </DialogContent>
    </Dialog>
  )
}
