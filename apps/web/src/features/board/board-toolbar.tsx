import { Columns3, LayoutTemplate, MoreHorizontal, Plus } from "lucide-react"
import type { Board, Project } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { OptionSelect } from "@/components/common"
import { useWorkbench, type Track } from "@/app/workbench-state"
import { WorkspacePicker } from "@/features/dock/workspace-picker"
import { requirementOptions } from "@/features/dock/frame-navigator"
import { useProjectActions } from "@/features/dock/use-project-actions"

const ALL = "__all"

export function BoardToolbar({
  data,
  canEdit,
  createTask,
  addColumn,
}: {
  data?: Board
  canEdit: boolean
  createTask: () => void
  addColumn: () => void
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
  return (
    <div className="pointer-events-auto flex flex-wrap items-center gap-2">
      <WorkspacePicker
        includeAll
        label="项目筛选"
        projects={wb.projects}
        value={wb.boardFilter}
        onValueChange={wb.setBoardFilter}
        className="w-40"
      />
      <ToggleGroup
        aria-label="看板轨道"
        variant="outline"
        size="sm"
        spacing={0}
        value={[wb.boardTrack]}
        onValueChange={(v) => {
          if (v[0]) wb.setBoardTrack(v[0] as Track)
        }}
      >
        <ToggleGroupItem value="global">全局模板</ToggleGroupItem>
        <ToggleGroupItem value="project" disabled={!project}>
          项目模板
        </ToggleGroupItem>
      </ToggleGroup>
      <Separator orientation="vertical" className="my-auto h-4 max-sm:hidden" />
      <OptionSelect
        label="按需求聚焦"
        className="w-44"
        value={wb.boardFocus ?? ALL}
        options={focusOptions}
        disabled={!data}
        onValueChange={(v) => wb.setBoardFocus(v === ALL ? null : v)}
      />
      <div className="ml-auto flex items-center gap-1">
        <Button type="button" size="sm" onClick={createTask}>
          <Plus />
          新建 Task
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!canEdit}
          onClick={addColumn}
        >
          <Columns3 />
          新增泳道列
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                aria-label="看板模板操作"
              />
            }
          >
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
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
