import type { ReactNode } from "react"
import { Frame as FrameIcon, Layers, LayoutGrid, Map as MapIcon } from "lucide-react"
import { cn } from "cn"
import type { Board, Canvas } from "@remy/shared"
import { useResource } from "@/lib/api"
import { Toggle } from "@/components/ui/toggle"
import { Skeleton } from "@/components/ui/skeleton"
import { boardPath, useWorkbench } from "@/app/workbench-state"

function Row({
  current,
  icon,
  label,
  meta,
  onClick,
}: {
  current: boolean
  icon: ReactNode
  label: string
  meta?: ReactNode
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-current={current ? "location" : undefined}
      onClick={onClick}
      className={cn(
        "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 dark:hover:bg-muted/50 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
        current && "bg-muted font-medium dark:bg-muted/50",
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {meta !== undefined && (
        <span className="text-xs text-muted-foreground tabular-nums">
          {meta}
        </span>
      )}
    </button>
  )
}

function RowsSkeleton() {
  return (
    <div className="flex flex-col gap-1.5" role="status" aria-label="正在载入">
      <Skeleton className="h-6" />
      <Skeleton className="h-6 w-4/5" />
    </div>
  )
}

const Heading = ({ children }: { children: ReactNode }) => (
  <span className="text-xs font-medium text-muted-foreground">{children}</span>
)

export function FrameNavigator() {
  const wb = useWorkbench()
  const q = useResource<Canvas>(
    "/canvas?space=" + encodeURIComponent(wb.space),
    { enabled: wb.view === "canvas" },
  )
  const current = wb.focus?.ids?.[0]
  return (
    <div className="flex flex-col gap-2">
      <Heading>矩形框</Heading>
      {!q.data ? (
        <RowsSkeleton />
      ) : q.data.frames.length ? (
        <div className="-mx-2 flex flex-col">
          {q.data.frames.map((f) => (
            <Row
              key={f.id}
              current={current === f.id}
              icon={<FrameIcon />}
              label={f.title}
              meta={q.data.nodes.filter((n) => n.canvasFrameId === f.id).length}
              onClick={() => wb.focusCanvas({ ids: [f.id] })}
            />
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          还没有矩形框，可在底部「新建」中添加。
        </p>
      )}
      <Toggle
        size="sm"
        variant="outline"
        pressed={wb.miniMap}
        onPressedChange={wb.setMiniMap}
        className="justify-start"
      >
        <MapIcon />
        小地图
      </Toggle>
    </div>
  )
}

export function RequirementFocusList() {
  const wb = useWorkbench()
  const q = useResource<Board>(boardPath(wb.boardTrack, wb.boardFilter), {
    enabled: wb.view === "board",
  })
  const requirements = q.data ? requirementOptions(q.data) : []
  return (
    <div className="flex flex-col gap-2">
      <Heading>按需求聚焦</Heading>
      {!q.data ? (
        <RowsSkeleton />
      ) : (
        <div className="-mx-2 flex flex-col">
          <Row
            current={!wb.boardFocus}
            icon={<LayoutGrid />}
            label="全览"
            meta={q.data.tasks.length}
            onClick={() => wb.setBoardFocus(null)}
          />
          {requirements.map((r) => (
            <Row
              key={r.id}
              current={wb.boardFocus === r.id}
              icon={<Layers />}
              label={r.title}
              meta={r.count}
              onClick={() => wb.setBoardFocus(r.id)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export function requirementOptions(board: Board) {
  const map = new Map<
    string,
    { id: string; title: string; count: number }
  >()
  for (const t of board.tasks) {
    const r = board.lineage[t.id]?.requirement
    if (!r) continue
    const entry = map.get(r.id) ?? { id: r.id, title: r.title, count: 0 }
    entry.count++
    map.set(r.id, entry)
  }
  return [...map.values()]
}
