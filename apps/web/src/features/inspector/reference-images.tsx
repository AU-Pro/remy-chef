import { useContext, useState } from "react"
import { ArrowDown, ArrowUp, Images, Unlink } from "lucide-react"
import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { T3_IMAGE_LIMIT, type CanvasImage } from "@remy/shared"
import { Blank, Failure, Loading } from "@/components/common"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { useCanvas } from "@/lib/use-canvas"
import { ImagePreview, ImageView } from "@/features/canvas/canvas-image"
import { CanvasImagePlacement, useCanvasImageInput } from "@/features/canvas/image-upload"

type Reference = { image: CanvasImage; label: string }
type Selection = {
  space: string
  images: CanvasImage[]
  body: string
  change: (images: CanvasImage[]) => void
}

const figure = (index: number) => "图 " + (index + 1)

type MarkdownNode = { type: string; children?: MarkdownNode[]; value?: string }

// Read only rendered prose. Markdown keeps code, image alt text and URLs out of
// text nodes, including nested lists, escaped delimiters and reference images.
export function ImageMentions({ text, images, before }: {
  text: string
  images: CanvasImage[]
  before?: CanvasImage[]
}) {
  if (!/图[ \t]*\d/.test(text)) return null
  function summarize() {
    return (root: MarkdownNode) => {
      const numbers = new Set<number>()
      function visit(node: MarkdownNode) {
        if (node.type === "text") {
          for (const match of node.value!.matchAll(/图[ \t]*(\d+)/g)) numbers.add(Number(match[1]))
        } else node.children?.forEach(visit)
      }
      visit(root)
      const references = [...numbers].sort((a, b) => a - b)
      const affected = references.filter((n) => before && before[n - 1]?.id !== images[n - 1]?.id)
      const missing = references.filter((n) => !images[n - 1])
      const labels = (list: number[]) => list.map((n) => "图 " + n).join("、")
      const notes = [
        !before && references.length && "正文引用 " + labels(references),
        affected.length && "受影响的引用 " + labels(affected),
        missing.length && "没有对应图片 " + labels(missing),
      ].filter(Boolean)
      root.children = notes.map((value) => ({ type: "paragraph", children: [{ type: "text", value: String(value) }] }))
    }
  }
  return (
    <div className="text-xs break-words text-muted-foreground empty:hidden" role="status">
      <Markdown remarkPlugins={[remarkGfm, summarize]}>{text}</Markdown>
    </div>
  )
}

export function ImagePicker({ space, images, body, change, close, submit = "确认选择", title = "选择参考图", busy }: Selection & {
  close: () => void
  title?: string
  submit?: string
  busy?: boolean
}) {
  const [open, setOpen] = useState(true)
  const [selected, setSelected] = useState(images)
  const [preview, setPreview] = useState<Reference | null>(null)
  const [review, setReview] = useState(false)
  const canvas = useCanvas(space)
  const positionOnCanvas = useContext(CanvasImagePlacement)
  const available = canvas.data?.images ?? []
  const upload = useCanvasImageInput(space, (index) => {
    if (positionOnCanvas) return positionOnCanvas(index)
    const first = canvas.data?.nodes[0]
    return { x: (first?.x ?? 40) + 260 * (available.length + index), y: (first?.y ?? 240) - 200 }
  })

  function move(index: number, by: number) {
    const next = selected.slice()
    next.splice(index + by, 0, ...next.splice(index, 1))
    setSelected(next)
  }
  const changes = images.flatMap((image, index) => {
    const next = selected.findIndex((item) => item.id === image.id)
    return index === next ? [] : [{ image, index, next }]
  })
  // Also show the incoming thumbnail when an old figure is replaced.
  if (changes.length) {
    selected.forEach((image, next) => {
      if (!images.some((current) => current.id === image.id)) changes.push({ image, next, index: -1 })
    })
  }

  function confirm() {
    setReview(false)
    change(selected)
    setOpen(false)
  }

  return (
    <Dialog open={open} onOpenChange={setOpen} onOpenChangeComplete={(show) => { if (!show) close() }}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>按选择顺序编号。正文插图不占图号。</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-auto overscroll-contain">
          {selected.length > 0 && (
            <section aria-label="已选参考图" className="flex flex-col gap-2">
              <h3 className="text-sm font-medium">已选 {selected.length} 张</h3>
              {selected.map((image, index) => (
                <div key={image.id} className="flex flex-wrap items-center gap-2" data-reference-id={image.id}>
                  <div className="h-12 w-20">
                    <ImageView image={image} label={figure(index)} enlarge={() => setPreview({ image, label: figure(index) })} />
                  </div>
                  <span className="text-sm tabular-nums">{figure(index)}</span>
                  {image.archivedAt && <Badge variant="warning-light">已从画布移除</Badge>}
                  <div className="ml-auto flex items-center gap-1">
                    <Button type="button" size="icon-sm" variant="ghost" aria-label={"上移" + figure(index)}
                      disabled={!index} onClick={() => move(index, -1)}><ArrowUp aria-hidden /></Button>
                    <Button type="button" size="icon-sm" variant="ghost" aria-label={"下移" + figure(index)}
                      disabled={index === selected.length - 1} onClick={() => move(index, 1)}><ArrowDown aria-hidden /></Button>
                    <Button type="button" size="sm" variant="ghost" aria-label={"解除关联" + figure(index)}
                      onClick={() => setSelected(selected.filter((item) => item.id !== image.id))}>
                      <Unlink aria-hidden />解除
                    </Button>
                  </div>
                </div>
              ))}
              {selected.length > T3_IMAGE_LIMIT && <p role="status" className="text-xs">可本地保存，派发给 T3 时最多支持 {T3_IMAGE_LIMIT} 张参考图。</p>}
            </section>
          )}
          <section aria-label="画布图片" className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium">当前空间的画布图片</h3>
              {available.length > 0 &&
                <Button type="button" size="sm" variant="outline" onClick={upload.open}>添加到画布</Button>}
            </div>
            {upload.field}
            {upload.status}
            {canvas.error ? <Failure error={canvas.error} retry={canvas.refetch} />
              : !canvas.data ? <Loading label="正在载入画布图片" />
              : !available.length ? (
                <Blank mascot={false} title="画布里还没有图片" description="先添加到画布，再选择要关联的图片。"
                  action="添加到画布" onClick={upload.open} />
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {available.map((image, index) => {
                    const order = selected.findIndex((item) => item.id === image.id)
                    const label = "画布图片 " + (index + 1)
                    return (
                      <div key={image.id} className="flex min-w-0 flex-col gap-1" data-image-id={image.id}>
                        <div className="aspect-[3/2] w-full">
                          <ImageView image={image} label={label} enlarge={() => setPreview({ image, label })} />
                        </div>
                        <Button type="button" size="sm" variant="outline" disabled={order >= 0}
                          aria-label={order >= 0 ? "已选为" + figure(order) : "选择" + label}
                          onClick={() => setSelected([...selected, image])}>
                          {order >= 0 ? "已选为" + figure(order) : "选择"}
                        </Button>
                      </div>
                    )
                  })}
                </div>
              )}
          </section>
        </div>
        <DialogFooter>
          <DialogClose render={<Button type="button" size="sm" variant="outline" />}>取消</DialogClose>
          <Button type="button" size="sm" disabled={busy || upload.busy}
            onClick={() => changes.length ? setReview(true) : confirm()}>{submit}</Button>
        </DialogFooter>
        {preview && <ImagePreview {...preview} close={() => setPreview(null)} />}
        <AlertDialog open={review} onOpenChange={setReview}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>核对图号变化</AlertDialogTitle>
              <AlertDialogDescription>正文原文保持不变，请核对图号指向的图片。</AlertDialogDescription>
            </AlertDialogHeader>
            <div className="flex min-h-0 flex-col gap-3 overflow-auto">
              {changes.map(({ image, index, next }) => (
                <div key={image.id} className="flex flex-wrap items-center gap-2 text-sm tabular-nums">
                  <div className="h-12 w-20"><ImageView image={image} label={figure(index < 0 ? next : index)} /></div>
                  {index < 0 ? "新增" : figure(index)} → {next < 0 ? "解除关联" : figure(next)}
                  {image.archivedAt && next < 0 && <Badge variant="warning-light">移除后无法重新关联</Badge>}
                </div>
              ))}
              <ImageMentions text={body} before={images} images={selected} />
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel size="sm">返回修改</AlertDialogCancel>
              <AlertDialogAction type="button" size="sm" onClick={confirm}>确认变更</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  )
}

export function ReferenceImages({ space, images, body, change, insert, disabled }: Selection & {
  insert?: (label: string) => void
  disabled?: boolean
}) {
  const [choosing, setChoosing] = useState(false)
  const [preview, setPreview] = useState<Reference | null>(null)
  return (
    <div className="reference-images flex min-w-0 shrink-0 items-center gap-2" role="group" aria-label="参考图">
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setChoosing(true)}>
        <Images aria-hidden />{images.length ? "管理参考图" : "选择参考图"}
      </Button>
      {images.length ? (
        <div className="flex min-w-0 items-center gap-3 overflow-x-auto overscroll-contain">
          {images.map((image, index) => (
            <div key={image.id} className="flex shrink-0 items-center gap-1" data-reference-id={image.id}>
              <div className="h-10 w-14">
                <ImageView image={image} label={figure(index)} enlarge={() => setPreview({ image, label: figure(index) })} />
              </div>
              <div className="flex flex-col items-start gap-1">
                {insert ? (
                  <Button type="button" size="xs" variant="ghost" disabled={disabled}
                    onMouseDown={(event) => event.preventDefault()} onClick={() => insert(figure(index))}>
                    插入{figure(index)}
                  </Button>
                ) : <span className="text-xs tabular-nums">{figure(index)}</span>}
                {image.archivedAt && <Badge variant="warning-light">已从画布移除</Badge>}
              </div>
            </div>
          ))}
        </div>
      ) : <span className="text-xs text-muted-foreground">可选，按选择顺序编号</span>}
      {choosing && (
        <ImagePicker space={space} images={images} body={body} close={() => setChoosing(false)}
          change={(next) => {
            if (next.length !== images.length || next.some((image, i) => image.id !== images[i].id)) change(next)
          }} />
      )}
      {preview && <ImagePreview {...preview} close={() => setPreview(null)} />}
    </div>
  )
}
