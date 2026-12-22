import { useState } from "react"
import { DeletedProjectsDialog } from "./project-archive"
import { WorkspacePicker } from "./workspace-picker"
import { ArchiveRestore, FolderPen, FolderPlus, LayoutTemplate, MoreHorizontal } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useWorkbench } from "@/app/workbench-state"
import { useProjectActions } from "./use-project-actions"

export function ProjectMenu() {
  const wb = useWorkbench()
  const { projects, openProjectDialog } = wb
  const board = wb.view === "board"
  const project = board ? wb.boardProject : wb.project
  const [deletedOpen, setDeletedOpen] = useState(false)
  const { toggleBoardMode } = useProjectActions()
  return (
    <>
      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-auto text-xs text-muted-foreground">工作空间</span>
        <Button type="button" size="sm" variant="ghost" disabled={!project} onClick={() => openProjectDialog(project)}>
          项目设置
        </Button>
      </div>
      <div className="flex items-center gap-1">
        <WorkspacePicker
          size="default"
          projects={projects}
          includeAll={board}
          label={board ? "项目筛选" : "切换工作空间"}
          value={board ? wb.boardFilter : wb.space}
          onValueChange={board ? wb.setBoardFilter : wb.switchSpace}
          onCreate={() => openProjectDialog()}
          className="flex-1"
        />
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                size="icon-lg"
                variant="outline"
                aria-label="项目操作"
              />
            }
          >
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuGroup>
              <DropdownMenuLabel>项目</DropdownMenuLabel>
              <DropdownMenuItem onClick={() => openProjectDialog()}>
                <FolderPlus />
                新建项目
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!project}
                onClick={() => project && openProjectDialog(project)}
              >
                <FolderPen />
                编辑项目
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={!project}
              onClick={() => project && toggleBoardMode(project)}
            >
              <LayoutTemplate />
              {project?.boardMode === "custom" ? "恢复全局模板" : "自定义项目模板"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => setDeletedOpen(true)}>
              <ArchiveRestore aria-hidden />
              已删除项目
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {deletedOpen && <DeletedProjectsDialog onClosed={() => setDeletedOpen(false)} />}
    </>
  )
}
