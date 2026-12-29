import { useState } from "react"
import type { Node, NodeProps } from "@xyflow/react"
import type { CanvasImage } from "@remy/shared"
import { Frame, FramePanel } from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"

export type ImageNode = Node<{ image: CanvasImage }, "image">
export const imageSize = { width: 240, height: 160 }

export function ImageView({ image, label, enlarge }: {
  image: CanvasImage
  label: string
  enlarge?: () => void
}) {
  const [state, setState] = useState<"loading" | "failed" | "ready">("loading")
  if (state === "failed") return (
    <div role="status" className="grid size-full place-items-center">
      <Button type="button" size="xs" variant="outline" className="nodrag nopan nokey"
        aria-label={"重试加载" + label} onClick={() => setState("loading")}>重试</Button>
    </div>
  )
  const content = (
    <>
      {state === "loading" && <Skeleton className="absolute inset-0" role="status" aria-label={"加载" + label} />}
      <img src={image.url} alt={label} draggable={false} decoding="async"
        className="size-full object-contain" onLoad={() => setState("ready")} onError={() => setState("failed")} />
    </>
  )
  return enlarge ? (
    <button type="button" aria-label={"放大" + label} onClick={enlarge}
      className="relative block size-full cursor-zoom-in bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
      {content}
    </button>
  ) : <div className="relative size-full">{content}</div>
}

export function ImagePreview({ image, label, close }: { image: CanvasImage; label: string; close: () => void }) {
  return (
    <Dialog defaultOpen onOpenChangeComplete={(open) => { if (!open) close() }}>
      <DialogContent size="lg" className="max-w-[min(94vw,96rem)]!">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription className={image.archivedAt ? undefined : "sr-only"}>
            {image.archivedAt ? "已从画布移除，原有引用仍可使用。" : "按 Esc 返回。"}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 basis-[80dvh]">
          <ImageView image={image} label={label} />
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function CanvasImageNode({ data, selected }: NodeProps<ImageNode>) {
  return (
    <Frame spacing="xs" className={selected ? "ring-2 ring-primary" : undefined}>
      <FramePanel>
        <div className="aspect-[3/2] w-full cursor-grab select-none active:cursor-grabbing">
          <ImageView image={data.image} label="画布图片" />
        </div>
      </FramePanel>
    </Frame>
  )
}
