import { Columns3, LayoutTemplate, MoreHorizontal } from "lucide-react"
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
import { OptionSelect } from "@/components/common"
import { useWorkbench } from "@/app/workbench-state"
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
    <div className="pointer-events-auto flex min-w-0 items-center gap-2">
      <WorkspacePicker
        includeAll
        label="项目筛选"
        projects={wb.projects}
        value={wb.boardFilter}
        onValueChange={wb.setBoardFilter}
        className="w-[190px] max-w-[54%]"
      />
      <Separator orientation="vertical" className="my-auto hidden h-4 @xl:block" />
      <OptionSelect
        label="按需求聚焦"
        className="min-w-0 flex-1 @xl:w-44 @xl:flex-none"
        value={wb.boardFocus ?? ALL}
        options={focusOptions}
        disabled={!data}
        onValueChange={(v) => wb.setBoardFocus(v === ALL ? null : v)}
      />
      <div className="ml-auto flex items-center gap-1">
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
