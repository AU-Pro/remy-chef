import { act, write } from "@/lib/api"
import { usePrompt } from "./common"

export function useChildTask(id: string) {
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
      if (v) await write("/requirements/" + id + "/tasks", "POST", v)
    })
}
