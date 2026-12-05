import type { Project } from "@remy/shared"
import { act, write } from "@/lib/api"
import { usePrompt } from "@/components/common"
import { useWorkbench } from "@/app/workbench-state"

export function useProjectActions() {
  const ask = usePrompt()
  const wb = useWorkbench()
  const editProject = (existing?: Project) =>
    act(async () => {
      const fields = await ask({
        title: existing ? "编辑项目" : "新建项目",
        fields: [
          { key: "name", label: "项目名", value: existing?.name },
          {
            key: "kind",
            label: "类型",
            value: existing?.kind ?? "workstream",
            options: [
              ["workstream", "工作项目"],
              ["code", "代码项目"],
            ],
          },
          {
            key: "localPath",
            label: "本机目录",
            optional: true,
            value: existing?.localPath ?? "",
          },
          {
            key: "t3ProjectId",
            label: "T3 项目标识",
            optional: true,
            value: existing?.t3ProjectId ?? "",
          },
          {
            key: "t3EnvironmentId",
            label: "T3 环境标识",
            optional: true,
            value: existing?.t3EnvironmentId ?? "",
          },
        ],
      })
      if (fields) {
        const p = await write<Project>(
          "/projects" + (existing ? "/" + existing.id : ""),
          existing ? "PATCH" : "POST",
          fields,
        )
        wb.switchSpace(p.id)
      }
    })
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
