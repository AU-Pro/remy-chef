import { useState } from "react"
import { cn } from "cn"
import { Columns3, FilterX, Minus, Plus } from "lucide-react"
import type { Board } from "@remy/shared"
import { useWorkbench } from "@/app/workbench-state"
import { NewTaskIcon } from "@/components/scenes/rubber-hose-icons"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { QuickFilter } from "./board-matrix"
import { DENSITY_LABEL, DENSITY_ORDER, type BoardDensity } from "./use-board-density"

const actionGroup = "inline-flex items-center gap-0 rounded-lg outline -outline-offset-1 outline-input"

export function BoardToolbar({
  data,
  canEdit,
  createTask,
  addColumn,
  density,
  setDensity,
  quick,
  setQuick,
  showEmpty,
  setShowEmpty,
  onClear,
}: {
  data?: Board
  canEdit: boolean
  createTask: () => void
  addColumn: () => void
  density: BoardDensity
  setDensity: (density: BoardDensity) => void
  quick: QuickFilter[]
  setQuick: (quick: QuickFilter[]) => void
  showEmpty: boolean
  setShowEmpty: (show: boolean) => void
  onClear: () => void
}) {
  const wb = useWorkbench()
  const [mode, setMode] = useState<"filters" | "size">()
  const sizing = mode === "size"
  const stalled = data?.stalledThresholdDays ?? 7
  return (
    <div className="pointer-events-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-2 [&_button[aria-pressed=true]]:bg-primary/20">
      <ToggleGroup
        variant="outline"
        size="sm"
        spacing={0}
        aria-label="看板工具"
        value={[mode ?? "filters"]}
        onValueChange={([value]) => {
          if (value === "filters" || value === "size") setMode(value)
        }}
      >
        <ToggleGroupItem value="filters">筛选</ToggleGroupItem>
        <ToggleGroupItem value="size">尺寸</ToggleGroupItem>
      </ToggleGroup>
      <div
        key={mode ?? "filters"}
        className={cn(
          "flex min-w-0 max-w-full flex-wrap items-center justify-end gap-x-3 gap-y-2 @max-[46rem]:order-last @max-[46rem]:basis-full",
          mode && "animate-in fade-in-0 duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:duration-150",
          sizing ? "motion-safe:slide-in-from-right-3" : "motion-safe:slide-in-from-left-3",
        )}
      >
        {sizing ? (
          <>
            <ToggleGroup
              variant="outline"
              size="sm"
              spacing={0}
              aria-label="看板密度"
              value={[density]}
              onValueChange={(value) => {
                if (value[0]) setDensity(value[0] as BoardDensity)
              }}
            >
              {DENSITY_ORDER.map((item) => (
                <ToggleGroupItem key={item} value={item}>{DENSITY_LABEL[item]}</ToggleGroupItem>
              ))}
            </ToggleGroup>
            <div role="group" aria-label="看板缩放" className={actionGroup}>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="缩小看板" title="缩小看板"
                disabled={wb.boardZoom === 60} onClick={() => wb.setBoardZoom(wb.boardZoom - 10)}>
                <Minus aria-hidden />
              </Button>
              <Separator orientation="vertical" aria-hidden />
              <Button type="button" variant="ghost" size="sm" className="tabular-nums"
                aria-label={`看板缩放 ${wb.boardZoom}%，还原至 100%`} title="还原至 100%"
                onClick={() => wb.setBoardZoom(100)}>
                <span className="min-w-[5ch]">{wb.boardZoom}%</span>
              </Button>
              <Separator orientation="vertical" aria-hidden />
              <Button type="button" variant="ghost" size="icon-sm" aria-label="放大看板" title="放大看板"
                disabled={wb.boardZoom === 150} onClick={() => wb.setBoardZoom(wb.boardZoom + 10)}>
                <Plus aria-hidden />
              </Button>
            </div>
          </>
        ) : (
          <>
            <ToggleGroup
              multiple
              variant="outline"
              size="sm"
              spacing={0}
              aria-label="快捷筛选"
              className="flex max-w-full flex-wrap justify-end"
              value={quick}
              onValueChange={(value) => setQuick(value as QuickFilter[])}
            >
              <ToggleGroupItem value="needsMe">需要我</ToggleGroupItem>
              <ToggleGroupItem value="urgent">S/P0/P1</ToggleGroupItem>
              <ToggleGroupItem value="running">T3 运行中</ToggleGroupItem>
              <ToggleGroupItem value="stalled">停滞 ≥ {stalled} 天</ToggleGroupItem>
            </ToggleGroup>
            <div role="group" aria-label="筛选操作" className={actionGroup}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowEmpty(!showEmpty)}
              >
                {showEmpty ? "隐藏空项目" : "显示空项目"}
              </Button>
              <Separator orientation="vertical" aria-hidden />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="清除筛选"
                title="清除筛选"
                disabled={wb.boardFilter === "all" && !wb.boardFocus && !quick.length}
                onClick={onClear}
              >
                <FilterX aria-hidden />
              </Button>
            </div>
          </>
        )}
      </div>
      <div className="flex items-center gap-1">
        <Button type="button" size="default" aria-label="新建 Task" className="remy-key-btn" onClick={createTask}>
          <NewTaskIcon />
          <span className="hidden @xs:inline">新建 Task</span>
        </Button>
        <Button type="button" variant="outline" disabled={!canEdit} onClick={addColumn}
          aria-label="新增泳道列" title="新增泳道列">
          <Columns3 aria-hidden />
          <span className="hidden @sm:inline">新增泳道列</span>
        </Button>
      </div>
    </div>
  )
}
