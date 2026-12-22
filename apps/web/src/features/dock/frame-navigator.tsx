import { useCanvas } from "@/lib/use-canvas"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useCanvasSelection } from "@/lib/canvas-selection"
import { kindIcons, kindTones } from "@/components/node-meta"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Failure } from "@/components/common"
import { groupCanvasLayers, readLayerExpansion } from "./canvas-layers"
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Frame as FrameIcon, LayoutGrid } from "lucide-react"
import { cn } from "cn"
import type { Board, WorkNode } from "@remy/shared"
import { useResource } from "@/lib/api"
import { Skeleton } from "@/components/ui/skeleton"
import { boardPath, useWorkbench, type Locatable } from "@/app/workbench-state"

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

// The mobile Sheet unmounts between openings. A still-selected child has already been revealed.
const revealedParents = new WeakMap<ReadonlySet<string>, Map<string, string>>()

export function FrameNavigator({ dismiss }: { dismiss?: () => void }) {
  const wb = useWorkbench()
  const q = useCanvas(wb.space)
  const selection = useCanvasSelection()
  const [expanded, setExpanded] = useState(() => readLayerExpansion(wb.space))
  const layers = useMemo(() => q.data && groupCanvasLayers(q.data), [q.data])
  const previousParents = useRef(revealedParents.get(selection) ?? new Map<string, string>())
  useEffect(() => {
    if (!layers) return
    const parents = new Map<string, string>()
    const reveal = new Set<string>()
    for (const { frame, members } of layers.groups) {
      for (const node of members) {
        if (!selection.has(node.id)) continue
        parents.set(node.id, frame.id)
        if (previousParents.current.get(node.id) !== frame.id) reveal.add(frame.id)
      }
    }
    previousParents.current = parents
    revealedParents.set(selection, parents)
    if (reveal.size) setExpanded((old) => {
      const closed = [...reveal].filter((id) => old[id] === false)
      return closed.length ? { ...old, ...Object.fromEntries(closed.map((id) => [id, true])) } : old
    })
  }, [selection, layers])
  useEffect(() => {
    try {
      localStorage.setItem("remy.layers." + wb.space, JSON.stringify(expanded))
    } catch {
      // The current session keeps its expansion state when storage is unavailable.
    }
  }, [wb.space, expanded])

  const activate = (id: string) => {
    wb.focusCanvas({ ids: [id], select: true })
    dismiss?.()
  }
  const cardRow = (node: WorkNode) => {
    const Icon = kindIcons[node.nodeKind]
    const frozen = node.status === "snoozed"
    return (
      <button key={node.id} type="button" className="layer-row layer-card" data-frozen={frozen || undefined}
        aria-current={selection.has(node.id) ? "location" : undefined} onClick={() => activate(node.id)}>
        <Icon className={kindTones[node.nodeKind]} />
        <span className={cn("truncate", frozen && "text-muted-foreground")}>{node.title}</span>
        {frozen && <small className="ml-auto text-xs text-muted-foreground">已冻结</small>}
      </button>
    )
  }
  const allOpen = layers?.groups.every(({ frame }) => expanded[frame.id] !== false)
  return (
    <section aria-label="图层" className="flex min-h-0 flex-1 flex-col gap-1">
      <div className="flex shrink-0 items-center justify-between">
        <Heading>图层</Heading>
        {!!layers?.groups.length && (
          <Button type="button" size="icon-xs" variant="ghost" aria-label={allOpen ? "全部折叠" : "全部展开"}
            onClick={() => setExpanded(Object.fromEntries(layers.groups.map(({ frame }) => [frame.id, !allOpen])))}>
            {allOpen ? <ChevronsDownUp /> : <ChevronsUpDown />}
          </Button>
        )}
      </div>
      <ScrollArea className="layer-scroll min-h-0 flex-1">
        {q.error ? <Failure error={q.error} retry={q.refetch} /> : !layers ? <RowsSkeleton />
          : !layers.groups.length && !layers.unframed.length ? (
            <p className="text-xs text-muted-foreground">在画布中新建卡片或矩形框后，会在这里显示。</p>
          ) : (
          <>
            {layers.groups.map(({ frame, members }) => {
              const open = expanded[frame.id] !== false
              return (
                <div key={frame.id} className="layer-group" data-expanded={open}>
                  <div className="flex items-center">
                    <button type="button" className="layer-disclosure" aria-expanded={open}
                      aria-label={(open ? "折叠" : "展开") + frame.title}
                      onClick={() => setExpanded((old) => ({ ...old, [frame.id]: !open }))}>
                      {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                    </button>
                    <button type="button" className="layer-row min-w-0 flex-1"
                      aria-current={selection.has(frame.id) ? "location" : undefined} onClick={() => activate(frame.id)}>
                      <FrameIcon aria-hidden /><span className="truncate">{frame.title}</span>
                      <span className="ml-auto text-xs text-muted-foreground tabular-nums">{members.length}</span>
                    </button>
                  </div>
                  {open && <div className="pl-4">{members.map(cardRow)}</div>}
                </div>
              )
            })}
            {layers.unframed.map(cardRow)}
          </>
        )}
      </ScrollArea>
    </section>
  )
}

export function RequirementFocusList({ dismiss }: { dismiss?: () => void }) {
  const wb = useWorkbench()
  const q = useResource<Board>(boardPath(wb.boardTrack, wb.boardFilter), {
    enabled: wb.view === "board",
  })
  const requirements = q.data ? requirementOptions(q.data) : []
  const focus = (requirement: Locatable | null) => {
    wb.setBoardFocus(requirement)
    dismiss?.()
  }
  return (
    <div role="group" aria-label="按需求聚焦" className="flex min-h-0 flex-1 flex-col gap-2">
      <Heading>按需求聚焦</Heading>
      {q.error ? <Failure error={q.error} retry={q.refetch} /> : !q.data ? (
        <RowsSkeleton />
      ) : (
        <ScrollArea className="layer-scroll min-h-0 flex-1">
          <Row
            current={!wb.boardFocus}
            icon={<LayoutGrid />}
            label="全览"
            meta={q.data.tasks.length}
            onClick={() => focus(null)}
          />
          {requirements.map((r) => (
            <Row
              key={r.id}
              current={wb.boardFocus === r.id}
              icon={<kindIcons.requirement />}
              label={r.title}
              meta={r.count}
              onClick={() => focus(r)}
            />
          ))}
        </ScrollArea>
      )}
    </div>
  )
}

export function requirementOptions(board: Board) {
  const map = new Map<
    string,
    Locatable & { title: string; count: number }
  >()
  for (const t of board.tasks) {
    const r = board.lineage[t.id]?.requirement
    if (!r) continue
    const entry = map.get(r.id) ?? { id: r.id, projectId: t.projectId, title: r.title, count: 0 }
    entry.count++
    map.set(r.id, entry)
  }
  return [...map.values()]
}
