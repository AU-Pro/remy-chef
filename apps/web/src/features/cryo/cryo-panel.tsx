import { useLayoutEffect, useRef, useState } from "react"
import { useMutation } from "@tanstack/react-query"
import {
  ArrowLeft, ArrowUpRight, Bell, Clock3, Ellipsis, Folder, GitMerge, LocateFixed,
  RefreshCcw, RotateCcw, Settings2, Snowflake, Sun, X,
} from "lucide-react"
import { toast } from "sonner"
import {
  cryoLevels, cryoNames, kindNames,
  type CryoLevel, type CryoNode, type CryoSpace,
} from "@remy/shared"
import { useWorkbench } from "@/app/workbench-state"
import { Blank, Failure, OptionSelect, relativeTime, type Option } from "@/components/common"
import { Badge } from "@/components/reui/badge"
import { Frame, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { CornerScene } from "@/components/scenes/corner-scene"
import { FridgeIcon, kindIcons } from "@/components/scenes/rubber-hose-icons"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { SheetClose } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { WorkspacePicker } from "@/features/dock/workspace-picker"
import { TaskLaunch, TaskLaunchHost } from "@/features/inspector/task-launch"
import { act, useResource, write } from "@/lib/api"

const variants = {
  dry: "success-light", chilled: "info-light", frozen: "primary-light", freezeDried: "invert-light",
} as const
const kinds = ["task", "requirement", "proposal", "idea", "note"] as const
const kindOptions: Option[] = [
  ["all", "全部类型"],
  ...kinds.map((kind): Option => [kind, kindNames[kind]]),
]

function CryoRow({ item, locate }: { item: CryoNode; locate: () => void }) {
  const project = item.projectName ?? "无项目"
  const thawed = item.coolingSince > item.lastProgressAt
  const change = useMutation({
    mutationFn: (operation: "freeze" | "unfreeze") =>
      act(() => write("/evolution/" + operation, "POST", { nodeIds: [item.id] }, "all")),
  })
  return (
    <li className="flex min-w-0 flex-col gap-1.5 py-3 first:pt-0 last:pb-0">
      <div className="flex items-start gap-2">
        <span className="line-clamp-2 min-w-0 flex-1 text-sm leading-6 font-medium wrap-anywhere" title={item.title}>
          {item.title}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {item.nodeKind === "task" && <TaskLaunch taskId={item.id} title={item.title} cardSize="xs" historyScope="all" />}
          <Button type="button" size="icon-xs" variant="ghost" aria-label="定位" title="在画布定位" onClick={locate}>
            <LocateFixed aria-hidden />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger render={
              <Button type="button" size="icon-xs" variant="ghost" aria-label={"更多操作 · " + item.title}
                disabled={change.isPending} />
            }>
              <Ellipsis aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {item.level !== "dry" && (
                <DropdownMenuItem onClick={() => change.mutate("unfreeze")}>
                  <Sun aria-hidden />解冻
                </DropdownMenuItem>
              )}
              {item.status === "open" && (
                <DropdownMenuItem onClick={() => change.mutate("freeze")}>
                  <Snowflake aria-hidden />{item.level === "dry" ? "冻结" : "手动冻结"}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <span className="flex min-w-0 flex-1 items-center gap-1" title={project}>
          <Folder className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{project}</span>
        </span>
        {item.status === "snoozed" && (
          <Badge variant="primary-light" className="dark:[--primary:var(--board-tone-primary-title)]">已手动冻结</Badge>
        )}
        <time className="flex shrink-0 items-center gap-1 tabular-nums"
          dateTime={item.coolingSince} title={new Date(item.coolingSince).toLocaleString()}>
          <Clock3 className="size-3.5" aria-hidden />
          {thawed ? `解冻后 ${item.days} 天` : `${item.days} 天未推进`}
        </time>
      </div>
      {item.reminder && (
        <p className="flex items-start gap-1.5 text-xs leading-5 wrap-anywhere">
          <Bell className="mt-0.5 size-3.5 shrink-0" aria-label="巡检提醒" />
          {item.reminder}
        </p>
      )}
    </li>
  )
}

function CryoRecords({ data, close }: { data: CryoSpace; close: () => void }) {
  const wb = useWorkbench()
  const [level, setLevel] = useState<CryoLevel>()
  const [project, setProject] = useState("all")
  const [kind, setKind] = useState("all")
  const [search, setSearch] = useState("")
  const results = useRef<HTMLDivElement>(null)
  const suggestionList = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (results.current) results.current.scrollTop = 0
  }, [level, project, kind, search])

  const filtered = !!level || project !== "all" || kind !== "all" || !!search
  const terms = search.trim().toLowerCase().split(/\s+/)
  const matches = data.nodes.filter((item) => {
    if (project !== "all" && (item.projectId ?? "none") !== project) return false
    if (kind !== "all" && item.nodeKind !== kind) return false
    const text = [item.title, item.projectName ?? "无项目", kindNames[item.nodeKind]].join(" ").toLowerCase()
    return terms.every((word) => text.includes(word))
  })
  const groups = cryoLevels.map((key) => ({
    key, nodes: matches.filter((item) => item.level === key),
  }))
  const visible = groups.filter((group) => group.nodes.length && (!level || group.key === level)).reverse()
  const ids = new Set(visible.flatMap((group) => group.nodes.map((item) => item.id)))
  const suggestions = data.suggestions.filter((group) => group.nodeIds.some((id) => ids.has(id)))
  const titles = new Map(data.nodes.map((item) => [item.id, item.title]))
  const { chilled, frozen, freezeDried } = data.thresholds
  const ranges = {
    dry: `不足 ${chilled} 天`,
    chilled: `${chilled} 天起`,
    frozen: `${frozen} 天起或手动冻结`,
    freezeDried: `${freezeDried} 天起`,
  }

  function reset() {
    setLevel(undefined)
    setProject("all")
    setKind("all")
    setSearch("")
  }

  return (
    <>
      <div className="flex shrink-0 flex-col gap-2">
        <Input type="search" aria-label="搜索冷藏室" placeholder="搜索标题、项目或类型"
          value={search} onChange={(event) => setSearch(event.target.value)} />
        <div className="flex items-center gap-2">
          <OptionSelect label="按类型筛选" value={kind} options={kindOptions}
            onValueChange={setKind} className="w-32 min-w-0" />
          <WorkspacePicker includeAll label="按项目筛选" projects={wb.projects} value={project}
            onValueChange={setProject} className="flex-1" />
        </div>
        <ToggleGroup variant="outline" size="sm" spacing={1} aria-label="温度档位"
          className="grid w-full grid-cols-2 @[21rem]:grid-cols-[1fr_1fr_1fr_1.4fr]"
          value={level ? [level] : []} onValueChange={(v) => setLevel(cryoLevels.find((key) => key === v[0]))}>
          {groups.map(({ key, nodes }) => (
            <ToggleGroupItem key={key} value={key} title={ranges[key]}
              className="justify-between aria-pressed:border-primary aria-pressed:bg-primary/10">
              {cryoNames[key]} <span className="text-xs tabular-nums">{nodes.length}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="flex items-center gap-1">
          <span className="flex-1 text-xs text-muted-foreground tabular-nums" role="status">
            {filtered ? `找到 ${ids.size} 条` : `共 ${ids.size} 条`}
          </span>
          {suggestions.length > 0 && (
            <Button type="button" variant="link" size="sm" onClick={() => {
              suggestionList.current?.focus()
              suggestionList.current?.scrollIntoView({ block: "start" })
            }}>
              <GitMerge data-icon="inline-start" aria-hidden />{suggestions.length} 条建议
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" aria-label="重置筛选" disabled={!filtered} onClick={reset}>
            <RotateCcw data-icon="inline-start" aria-hidden />重置
          </Button>
        </div>
      </div>
      <div ref={results} className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto scroll-pt-10 overscroll-contain [@media(max-height:480px)]:flex-none [@media(max-height:480px)]:overflow-visible">
        {visible.map(({ key, nodes }) => (
          <Frame key={key} spacing="sm" className="shrink-0 overflow-clip">
            <FrameHeader className="sticky top-0 z-20 flex-row items-center justify-between gap-2 bg-muted">
              <Badge variant={variants[key]} className="dark:[--primary:var(--board-tone-primary-title)] dark:[--info:var(--board-tone-info-title)]">
                {cryoNames[key]}
              </Badge>
              <span className="text-xs text-muted-foreground tabular-nums">{ranges[key]}</span>
            </FrameHeader>
            {kinds.map((type) => {
              const rows = nodes.filter((item) => item.nodeKind === type)
              if (!rows.length) return null
              const Icon = kindIcons[type]
              return (
                <FramePanel key={type} className="flex flex-col gap-3">
                  <h3 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
                    <Icon className="size-5" />
                    {kindNames[type]}
                    <span className="text-xs font-medium text-muted-foreground tabular-nums">{rows.length}</span>
                  </h3>
                  <ul className="divide-y divide-border" aria-label={cryoNames[key] + " · " + kindNames[type]}>
                    {rows.map((item) => (
                      <CryoRow key={item.id} item={item} locate={() => {
                        close()
                        wb.locateOnCanvas(item)
                      }} />
                    ))}
                  </ul>
                </FramePanel>
              )
            })}
          </Frame>
        ))}
        {!visible.length && (
          <Blank title={filtered ? "没有匹配的记录" : "还没有活动节点"}
            description={filtered ? "清除筛选后查看所有项目。" : "到画布记下一个想法。"}
            action={filtered ? "查看全部" : "前往画布"}
            actionIcon={filtered ? <RotateCcw aria-hidden /> : <ArrowUpRight aria-hidden />}
            media={<FridgeIcon className="size-6" />}
            onClick={filtered ? reset : () => {
              close()
              wb.setView("canvas")
            }} />
        )}
        {suggestions.length > 0 && (
          <div className="flex shrink-0 flex-col gap-3" tabIndex={-1} ref={suggestionList}>
            {suggestions.map((group) => (
              <Frame key={group.id} spacing="sm">
                <FrameHeader className="flex-row items-center justify-between gap-2">
                  <FrameTitle className="shrink-0">合并建议</FrameTitle>
                  <span className="truncate text-xs text-muted-foreground">
                    {wb.projects.find((p) => p.id === group.projectId)?.name ?? "无项目"}
                  </span>
                </FrameHeader>
                <FramePanel className="flex flex-col gap-2">
                  <p className="text-sm wrap-anywhere">{group.summary}</p>
                  <p className="text-xs text-muted-foreground wrap-anywhere">
                    {group.nodeIds.map((id) => titles.get(id)).join("、")}
                  </p>
                  <Button type="button" size="sm" onClick={() => {
                    close()
                    wb.previewMerge(group)
                  }}>
                    <GitMerge data-icon="inline-start" aria-hidden />在画布高亮并预览连线
                  </Button>
                </FramePanel>
              </Frame>
            ))}
          </div>
        )}
      </div>
    </>
  )
}

export function CryoPanel({ query, dismiss }: {
  query: ReturnType<typeof useResource<CryoSpace>>
  dismiss?: () => void
}) {
  const wb = useWorkbench()
  const scan = useMutation({
    mutationFn: () => act(async () => {
      const result = await write<{ reminders: number }>("/cryo/scan", "POST", {}, "all")
      toast.success(`巡检完成，新增 ${result.reminders} 条提醒`)
    }),
  })
  const lastScan = query.data?.lastScanAt
  function close() {
    wb.setCryoOpen(false)
    dismiss?.()
  }
  return (
    <section
      data-cryo-panel=""
      data-launch-surface=""
      {...wb.historySurface("cryo")}
      className="@container flex h-full min-h-0 min-w-0 flex-1 flex-col gap-3 p-4 scroll-pt-10 [@media(max-height:480px)]:overflow-y-auto"
      aria-label="冷藏室"
    >
      <header className="flex shrink-0 items-center gap-2">
        <Button type="button" variant="ghost" size="icon-sm" aria-label="返回工作台导航" onClick={() => wb.setCryoOpen(false)}>
          <ArrowLeft aria-hidden />
        </Button>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="text-base font-semibold tracking-tight">冷藏室</h2>
          {query.data && (
            <span className="truncate text-xs text-muted-foreground" role="status"
              title={lastScan ? new Date(lastScan).toLocaleString() : undefined}>
              {lastScan ? `${relativeTime(lastScan)}巡检` : "尚未巡检"}
            </span>
          )}
        </div>
        <div className="hidden @[22rem]:block">
          <CornerScene kind="cryo" className="w-28" />
        </div>
        <div className="flex items-center gap-1">
          <Button type="button" size="sm" variant="outline" aria-label="立即巡检"
            disabled={!query.data || scan.isPending} onClick={() => scan.mutate()}>
            <RefreshCcw data-icon="inline-start" aria-hidden />巡检
          </Button>
          <Button type="button" size="icon-sm" variant="ghost" aria-label="冷藏室设置" title="冷藏室设置"
            onClick={() => wb.setPrefsOpen(true)}>
            <Settings2 aria-hidden />
          </Button>
          {dismiss && (
            <SheetClose render={<Button type="button" size="icon-sm" variant="ghost" aria-label="关闭冷藏室" />}>
              <X aria-hidden />
            </SheetClose>
          )}
        </div>
      </header>
      <TaskLaunchHost>
        {query.error ? <Failure error={query.error} retry={query.refetch} /> : !query.data ? (
          <div className="flex min-h-0 flex-col gap-3 overflow-hidden" role="status" aria-label="正在读取冷藏室" aria-busy>
            <Skeleton className="h-8 shrink-0" />
            <Skeleton className="h-16 shrink-0" />
            <Skeleton className="h-4 w-20 shrink-0" />
            <Skeleton className="h-32 shrink-0" />
            <Skeleton className="h-24 shrink-0" />
          </div>
        ) : (
          <CryoRecords data={query.data} close={close} />
        )}
      </TaskLaunchHost>
    </section>
  )
}
