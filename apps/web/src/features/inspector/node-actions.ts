import type { WorkNode } from "@remy/shared"
import { useWorkbench } from "@/app/workbench-state"
import { usePrompt } from "@/components/common"
import { act, write } from "@/lib/api"
import { cancelNodeUploads } from "@/lib/media"

export function useArchiveNode() {
  const ask = usePrompt()
  const { closeInspector } = useWorkbench()
  return async (id: string, onConfirm?: () => void) => {
    const confirmed = await ask({
      title: "归档此节点？",
      description: "节点将移出画布与活动看板。",
      confirm: true,
      submit: "归档",
    })
    if (!confirmed) return false
    cancelNodeUploads(id)
    onConfirm?.()
    await write("/nodes/" + id, "DELETE", {})
    closeInspector(id)
    return true
  }
}

export function freezeAction(nodes: WorkNode[]) {
  if (!nodes.length) return null
  if (nodes.every((n) => n.status === "open")) return "freeze"
  if (nodes.every((n) => n.status === "snoozed" && n.cryoOverride === "frozen")) return "unfreeze"
  return null
}

export function freezeControl(n: WorkNode) {
  const operation = freezeAction([n])
  return {
    label: n.status === "snoozed" ? "解冻" : "冻结",
    disabled: !operation,
    onClick: operation
      ? () => act(() => write("/evolution/" + operation, "POST", { nodeIds: [n.id] }))
      : undefined,
  }
}
