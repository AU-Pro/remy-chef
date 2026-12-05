import { FolderPen, FolderPlus, LayoutTemplate, MoreHorizontal } from "lucide-react"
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
  const { project } = useWorkbench()
  const { editProject, toggleBoardMode } = useProjectActions()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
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
          <DropdownMenuItem onClick={() => editProject()}>
            <FolderPlus />
            新建项目
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!project}
            onClick={() => project && editProject(project)}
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
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
