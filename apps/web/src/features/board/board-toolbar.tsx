import { Columns3, FilterX, LayoutTemplate, MoreHorizontal } from "lucide-react"
import { NewTaskIcon } from "@/components/scenes/rubber-hose-icons"
import type { Board, Project } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { OptionSelect } from "@/components/common"
import { useWorkbench } from "@/app/workbench-state"
import { WorkspacePicker } from "@/features/dock/workspace-picker"
import { requirementOptions } from "@/features/dock/frame-navigator"
import { useProjectActions } from "@/features/dock/use-project-actions"
import type { QuickFilter } from "./board-matrix"
import { DENSITY_LABEL, DENSITY_ORDER, type BoardDensity } from "./use-board-density"

const ALL = "__all"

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
  const { toggleBoardMode } = useProjectActions()
  const project: Project | undefined = wb.boardProject
  const requirements = data ? requirementOptions(data) : []
  const focusOptions: [string, string][] = [
    [ALL, "全览"],
    ...requirements.map((r) => [r.id, r.title] as [string, string]),
  ]
  if (wb.boardFocus && !requirements.some((r) => r.id === wb.boardFocus))
    focusOptions.push([wb.boardFocus, "当前需求"])
  const stalled = data?.stalledThresholdDays ?? 7
  return (
    <div className="pointer-events-auto flex min-w-0 flex-wrap items-center gap-2">
      <WorkspacePicker
        includeAll
        label="项目筛选"
        projects={wb.projects}
        value={wb.boardFilter}
        onValueChange={wb.setBoardFilter}
        className="w-[160px] min-w-[120px] max-w-[54%]"
      />
      <Separator orientation="vertical" className="my-auto hidden h-4 @xl:block" />
      <OptionSelect
        label="按需求聚焦"
        className="min-w-[120px] flex-1 @xl:w-44 @xl:flex-none"
        value={wb.boardFocus ?? ALL}
        options={focusOptions}
        disabled={!data}
        onValueChange={(v) => wb.setBoardFocus(v === ALL ? null : v)}
      />
      <ToggleGroup
        multiple
        variant="outline"
        size="sm"
        spacing={1}
        aria-label="快捷筛选"
        className="flex max-w-full flex-wrap"
        value={quick}
        onValueChange={(value) => setQuick(value as QuickFilter[])}
      >
        <ToggleGroupItem value="needsMe">需要我</ToggleGroupItem>
        <ToggleGroupItem value="urgent">P0/P1</ToggleGroupItem>
        <ToggleGroupItem value="running">T3 运行中</ToggleGroupItem>
        <ToggleGroupItem value="stalled">停滞 ≥ {stalled} 天</ToggleGroupItem>
      </ToggleGroup>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-pressed={showEmpty}
        onClick={() => setShowEmpty(!showEmpty)}
      >
        {showEmpty ? "隐藏空项目" : "显示空项目"}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="清除筛选"
        title="清除筛选"
        disabled={wb.boardFilter === "all" && !wb.boardFocus && !quick.length}
        onClick={onClear}
      >
        <FilterX aria-hidden />
      </Button>
      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
        <ToggleGroup
          variant="outline"
          size="sm"
          spacing={1}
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
        <Button type="button" size="default" aria-label="新建 Task" className="remy-key-btn" onClick={createTask}>
          <NewTaskIcon />
          <span className="hidden @xl:inline">新建 Task</span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                size="icon"
                variant="outline"
                aria-label="看板模板操作"
              />
            }
          >
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem disabled={!canEdit} onClick={addColumn}>
              <Columns3 aria-hidden />
              新增泳道列
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!project}
              onClick={() => project && toggleBoardMode(project)}
            >
              <LayoutTemplate />
              {project?.boardMode === "custom" ? "恢复全局模板" : "自定义项目模板"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}
