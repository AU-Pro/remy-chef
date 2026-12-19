import type { Project } from "@remy/shared"
import { act, write } from "@/lib/api"
import { usePrompt } from "@/components/common"
import { useWorkbench } from "@/app/workbench-state"

export function useProjectActions() {
  const ask = usePrompt()
  const wb = useWorkbench()
  const editProject = (existing?: Project) => wb.openProjectDialog(existing)
  const toggleBoardMode = (p: Project) =>
    act(async () => {
      const custom = p.boardMode === "custom"
      if (
        !(await ask({
          title: custom ? "恢复全局模板？" : "启用项目自定义模板？",
          description: custom
            ? "项目列将移除，所有 Task 按全局顺序排列。"
            : "复制当前全局列后，可独立调整此项目的列与顺序。",
          confirm: true,
        }))
      )
        return
      await write("/projects/" + p.id + "/board-mode", "PUT", {
        mode: custom ? "global" : "custom",
      })
    })
  return { editProject, toggleBoardMode }
}
