import { flushSync } from "react-dom"
import { PanelLeft, PanelRight, RefreshCcw, Trash2 } from "lucide-react"
import type { Preview, Project, Settings } from "@remy/shared"
import { act, api, client, refresh, useResource } from "@/lib/api"
import { drafts } from "@/lib/drafts"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { useTheme } from "@/components/theme"
import { Failure, PromptProvider, usePrompt } from "@/components/common"
import { useWorkbench } from "@/app/workbench-state"
import { CryoSettings } from "./cryo-settings"
import { themes } from "@/features/dock/theme-menu"

function Row({
  title,
  description,
  children,
}: {
  title: string
  description: string
  children: React.ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{description}</span>
      </div>
      {children}
    </div>
  )
}

/** Always mounted; `open` drives it so Base UI can play the close animation. */
export function PreferencesDialog() {
  const wb = useWorkbench()
  return (
    <Dialog open={wb.prefsOpen} onOpenChange={wb.setPrefsOpen}>
      <DialogContent>
        <PromptProvider><PreferencesBody /></PromptProvider>
      </DialogContent>
    </Dialog>
  )
}

function PreferencesBody() {
  const wb = useWorkbench()
  const { settings, change } = useTheme()
  const ask = usePrompt()
  const q = useResource<Preview>("/seed/preview", { enabled: wb.prefsOpen })
  const seed = (op: "clear" | "reload") =>
    act(async () => {
      const counts = (await q.refetch()).data?.[op]
      if (!counts) throw Error("无法获取示例计数，请重试")
      const title = op === "clear" ? "清空示例" : "重载示例"
      if (
        !(await ask({
          title: title + "？",
          description:
            "将移除 " +
            counts.removed +
            " 条示例记录，保留 " +
            counts.retained +
            " 条被引用记录，载入 " +
            counts.loaded +
            " 条。你的记录将保留。",
          confirm: true,
          submit: title,
        }))
      )
        return
      await api("/seed/" + op, "POST", {})
      drafts.clear()
      const fresh = await api<Project[]>("/projects")
      // Switch away from removed records before their observers can refetch.
      flushSync(() => {
        client.setQueryData(["/projects"], fresh)
        wb.resetAfterSeed(fresh)
        wb.setPrefsOpen(false)
      })
      await refresh()
    })
  return (
    <>
        <DialogHeader>
          <DialogTitle>工作台设置</DialogTitle>
          <DialogDescription>外观和数据偏好保存在这台电脑。</DialogDescription>
        </DialogHeader>
        <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-1">
          <Row title="主题" description="跟随系统或固定浅色、深色">
            <ToggleGroup
              aria-label="主题"
              variant="outline"
              size="sm"
              spacing={0}
              value={[settings.theme]}
              onValueChange={(v) => {
                if (v[0]) change({ theme: v[0] as Settings["theme"] })
              }}
            >
              {themes.map(([value, label, Icon]) => (
                <ToggleGroupItem key={value} value={value} aria-label={label}>
                  <Icon />
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Row>
          <Row title="浮栏停靠" description="检视器在右，草稿簿在左">
            <ToggleGroup
              aria-label="浮栏停靠"
              variant="outline"
              size="sm"
              spacing={0}
              value={[settings.navDock]}
              onValueChange={(v) => {
                if (v[0]) change({ navDock: v[0] as Settings["navDock"] })
              }}
            >
              <ToggleGroupItem value="left">
                <PanelLeft />
                左侧
              </ToggleGroupItem>
              <ToggleGroupItem value="right">
                <PanelRight />
                右侧
              </ToggleGroupItem>
            </ToggleGroup>
          </Row>
          <Separator />
          <CryoSettings />
          <Separator />
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">示例数据</span>
              <span className="text-xs text-muted-foreground">
                只动示例记录，你创建或引用的内容会保留。
              </span>
            </div>
            {q.error ? (
              <Failure error={q.error} retry={q.refetch} />
            ) : !q.data ? (
              <div className="flex gap-2" role="status" aria-label="正在读取示例计数">
                <Skeleton className="h-8 w-24" />
                <Skeleton className="h-8 w-24" />
              </div>
            ) : (
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => seed("clear")}>
                  <Trash2 />
                  清空示例
                </Button>
                <Button type="button" variant="outline" onClick={() => seed("reload")}>
                  <RefreshCcw />
                  重载示例
                </Button>
              </div>
            )}
          </div>
        </div>
    </>
  )
}
