import { useState } from "react"
import { mergedBody, type CanvasImage, type WorkNode } from "@remy/shared"
import { useWorkbench } from "@/app/workbench-state"
import { Field } from "@/components/common"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { ReferenceImages } from "@/features/inspector/reference-images"
import { write } from "@/lib/api"
import type { Point } from "@/lib/geometry"

export type RequirementAction = { position: Point } | { sources: WorkNode[] }

export function RequirementDialog({ action, space, close }: {
  action: RequirementAction
  space: string
  close: () => void
}) {
  const wb = useWorkbench()
  const [open, setOpen] = useState(true)
  const [title, setTitle] = useState("")
  const [images, setImages] = useState<CanvasImage[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const merging = "sources" in action

  async function submit() {
    if (!title.trim() || busy) return
    setBusy(true)
    setError("")
    const fields = { title, imageIds: images.length ? images.map((image) => image.id) : undefined }
    try {
      const node = merging
        ? await write<WorkNode>("/evolution/merge", "POST", {
            ...fields, sourceIds: action.sources.map((node) => node.id),
          }, space)
        : await write<WorkNode>("/nodes", "POST", {
            ...fields, nodeKind: "requirement", projectId: space === "none" ? null : space, ...action.position,
          }, space)
      setOpen(false)
      wb.nodesCreated([node])
      wb.openInspector(node)
    } catch (e) {
      setError(e instanceof Error ? e.message : "提交失败，请重试")
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!busy) setOpen(value) }}
      onOpenChangeComplete={(value) => { if (!value) close() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{merging ? "合并为需求" : "新建需求"}</DialogTitle>
          <DialogDescription>
            {merging ? `将「${action.sources.map((item) => item.title).join("」、「")}」汇总成新需求，并保留全部来源。`
              : "填写标题后保存到当前空间。"}
          </DialogDescription>
        </DialogHeader>
        <form className="flex min-h-0 flex-col gap-4" onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}>
          <Field label="标题">
            <Input size="sm" required value={title} disabled={busy} onChange={(event) => setTitle(event.target.value)} />
          </Field>
          <ReferenceImages space={space} images={images} change={setImages}
            body={merging ? mergedBody(action.sources) : ""} disabled={busy} />
          {error && <p role="status" className="text-sm">{error}</p>}
          <DialogFooter>
            <DialogClose render={<Button type="button" size="sm" variant="outline" disabled={busy} />}>取消</DialogClose>
            <Button size="sm" type="submit" disabled={!title.trim() || busy}>
              {error ? "重试" : merging ? "确认合并" : "创建"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
