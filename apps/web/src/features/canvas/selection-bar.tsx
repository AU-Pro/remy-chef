import { ArrowUpRight, Copy, Expand, Focus, GitMerge, PenLine, Snowflake, Split, Trash2, Workflow } from "lucide-react"
import type { CanvasImage, Frame as FrameData, WorkNode } from "@remy/shared"
import { useIsMutating, useMutation } from "@tanstack/react-query"
import { client } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { Frame, FramePanel } from "@/components/reui/frame"
import { freezeAction } from "@/features/inspector/node-actions"
import { NodeConversion } from "@/features/inspector/node-conversion"
import { canMerge } from "./merge-preview"
import { FrameInlineEditor } from "./frame-inline-editor"

export type EvolutionOp = "merge" | "split" | "quick-task" | "freeze" | "unfreeze"
const openTopic = (n: WorkNode) => n.status === "open" && (n.nodeKind === "proposal" || n.nodeKind === "idea")

export { freezeAction }

function Divider() {
  return <Separator orientation="vertical" className="my-auto h-4" />
}

// The shared mutation stays pending through the write and refresh, even if the tray remounts.
function useSelectionAction(key: string[], run: () => Promise<unknown>) {
  const filter = { mutationKey: key, exact: true }
  const pending = useIsMutating(filter, client)
  const mutation = useMutation({ mutationKey: key, mutationFn: run }, client)
  return {
    disabled: pending > 0,
    onClick: () => {
      if (!client.isMutating(filter)) mutation.mutate()
    },
  }
}

export function SelectionBar({
  space, nodes, frames, images = [], previewImage, members, focusTitle, titleFocused, edit, focus, duplicate, kitchen, evolve, archive,
}: {
  space: string
  nodes: WorkNode[]
  frames: FrameData[]
  images?: CanvasImage[]
  previewImage?: (image: CanvasImage) => void
  members: WorkNode[]
  titleFocused: () => void
  focusTitle: number
  edit: (n: WorkNode, trigger?: HTMLElement | null) => void
  focus: (id: string) => void
  duplicate: (n: WorkNode) => void
  kitchen: (n: WorkNode) => void
  evolve: (op: EvolutionOp, targets: WorkNode[]) => Promise<unknown>
  archive: () => Promise<unknown>
}) {
  const one = !images.length && nodes.length === 1 ? nodes[0] : null
  const onlyFrame = !images.length && frames.length === 1 && !nodes.length ? frames[0] : null
  const targets = onlyFrame ? members : nodes
  const freeze = images.length ? null : freezeAction(targets)
  const destructive = images[0] ?? onlyFrame ?? (frames.length === 0 ? one : null)
  const archiveAction = useSelectionAction(["archive", space, destructive?.id ?? ""], archive)
  const freezeSelection = useSelectionAction(
    [freeze ?? "", space, ...targets.map((node) => node.id).sort()],
    async () => { if (freeze) await evolve(freeze, targets) },
  )
  return (
    <Frame spacing="xs" className="selection-tray pointer-events-auto bg-float" role="group" aria-label="画布选择操作">
      <FramePanel className="flex items-center gap-1">
        <span className="px-1.5 text-xs text-muted-foreground tabular-nums">
          {onlyFrame ? "矩形框" : "已选 " + [
            nodes.length && `${nodes.length} 张卡片`,
            frames.length && `${frames.length} 个框`,
            images.length && `${images.length} 张图片`,
          ].filter(Boolean).join("、")}
        </span>
        {images.length === 1 && <>
          <Divider />
          <Button type="button" size="sm" variant="ghost" onClick={() => previewImage?.(images[0])}>
            <Expand aria-hidden />预览图片
          </Button>
        </>}
        {onlyFrame && <>
          <Divider />
          <FrameInlineEditor key={space + "/" + onlyFrame.id} space={space} frame={onlyFrame} focusTitle={focusTitle} titleFocused={titleFocused} />
        </>}
        {one && <>
          <Divider />
          <Button type="button" size="sm" variant="ghost" onClick={(e) => edit(one, e.currentTarget)}><PenLine />编辑</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => focus(one.id)}><Focus />聚焦</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => duplicate(one)}><Copy />复制</Button>
          {!frames.length && <NodeConversion node={one} />}
          {one.nodeKind === "task" && <>
            <Divider />
            <Button type="button" size="sm" variant="ghost" onClick={() => kitchen(one)}>去后厨看板<ArrowUpRight data-icon="inline-end" /></Button>
          </>}
          {openTopic(one) && <>
            <Divider />
            <Button type="button" size="sm" variant="ghost" onClick={() => evolve("split", nodes)}><Split />拆分</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => evolve("quick-task", nodes)}><Workflow />快捷 Task</Button>
          </>}
        </>}
        {!images.length && canMerge(nodes) && <>
          <Divider />
          <Button type="button" size="sm" onClick={() => evolve("merge", nodes)}><GitMerge />合并为需求</Button>
        </>}
        {freeze && <>
          <Divider />
          <Button type="button" size="sm" variant="ghost" {...freezeSelection}>
            <Snowflake />{freeze === "freeze" ? "冻结" : "解冻"}
          </Button>
        </>}
        {destructive && <>
          <Divider />
          <Button type="button" size="sm" variant="destructive-ghost" {...archiveAction}><Trash2 />{images.length ? "移除图片" : onlyFrame ? "删除框" : "归档"}</Button>
        </>}
      </FramePanel>
    </Frame>
  )
}
