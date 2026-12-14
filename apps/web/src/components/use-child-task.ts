import type { WorkNode } from "@remy/shared"
import { useOptionalWorkbench } from "@/app/workbench-state"
import { act, write } from "@/lib/api"
import { usePrompt } from "./common"

export function useChildTask(id: string) {
  const wb = useOptionalWorkbench()
  const ask = usePrompt()
  return () =>
    act(async () => {
      const v = await ask({
        title: "新增子 Task",
        fields: [
          { key: "title", label: "Task 标题" },
          { key: "bodyMd", label: "说明", long: true, optional: true },
        ],
        submit: "创建 Task",
      })
      if (v) {
        const node = await write<WorkNode>("/requirements/" + id + "/tasks", "POST", v)
        wb?.nodesCreated([node])
      }
    })
}
