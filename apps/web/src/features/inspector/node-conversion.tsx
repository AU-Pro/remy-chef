import { useIsMutating, useMutation } from "@tanstack/react-query"
import { conversionTargets, kindNames, type NodeConvert, type NodeKind, type WorkNode } from "@remy/shared"
import { toast } from "sonner"
import { useOptionalWorkbench } from "@/app/workbench-state"
import { Button } from "@/components/ui/button"
import { api, client, refresh } from "@/lib/api"
import { drafts } from "@/lib/drafts"
import { flushVersion } from "./target-version"

function label(kind: NodeKind) {
  return kind === "task" ? "转为 Task" : "转为" + kindNames[kind]
}

async function convert(node: WorkNode, toKind: NodeKind) {
  const { id, nodeKind: fromKind } = node
  // A closed editor releases its entry as soon as its pending save finishes.
  const pending = drafts.entries.get(id)
  await Promise.all([drafts.flush(id), flushVersion(id)])
  const draft = drafts.entries.get(id) ?? pending
  if (draft?.conflict) throw Error("请先处理正文冲突，再转换卡片类型")
  if (draft && draft.value !== draft.base) throw Error("请先保存标题和正文，再转换卡片类型")
  return api<WorkNode>("/nodes/" + id + "/convert", "POST", {
    fromKind, toKind, space: node.projectId ?? "none",
    expectedBodyRevision: draft?.revision ?? node.bodyRevision,
  } satisfies NodeConvert)
}

export function NodeConversion({ node }: { node: WorkNode }) {
  const wb = useOptionalWorkbench()
  const mutationKey = ["convert-node", node.id]
  const pending = useIsMutating({ mutationKey }, client)
  const conversion = useMutation({
    mutationKey,
    mutationFn: (toKind: NodeKind) => convert(node, toKind),
    onSuccess: async (saved) => {
      if (wb?.inspect?.id === saved.id) wb.openInspector(saved)
      if (wb?.boardFocus === saved.id) wb.setBoardFocus(null)
      // The old Task panel may still be mounted until React commits the change.
      if (node.nodeKind === "task")
        client.removeQueries({ predicate: ({ queryKey }) => String(queryKey[0]).startsWith("/tasks/" + saved.id + "/") })
      await refresh()
      toast.success("已" + label(saved.nodeKind))
    },
    onError: async (error) => {
      toast.error(error.message)
      await refresh()
    },
  }, client)
  const targets = conversionTargets[node.nodeKind]
  if (!targets.length || node.status !== "open") return null
  return (
    <div className="flex items-center gap-1" role="group" aria-label="转换卡片类型">
      {targets.map((kind) => (
        <Button key={kind} type="button" size="sm" variant="outline" disabled={pending > 0}
          onClick={() => conversion.mutate(kind)}>
          {label(kind)}
        </Button>
      ))}
    </div>
  )
}
