import { useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent } from "react"
import { MEDIA_ACCEPT } from "@remy/shared"
import { enqueueNodeImages, imageFilesFromTransfer } from "@/lib/media"

type Options = {
  nodeId: string
  projectId: string | null
  body: () => string
  selection: () => { start: number; end: number } | null
}

export function useEditorImages({ nodeId, projectId, body, selection }: Options) {
  const inputRef = useRef<HTMLInputElement>(null)
  const depth = useRef(0)
  const [dragOver, setDragOver] = useState(false)

  function take(files: File[]) {
    if (!files.length) return
    const text = body()
    const range = selection()
    enqueueNodeImages(nodeId, projectId, files, {
      body: text,
      start: range?.start ?? text.length,
      end: range?.end ?? text.length,
    })
  }

  function onPaste(event: ClipboardEvent) {
    const images = imageFilesFromTransfer(event.clipboardData)
    if (!images.length) return
    event.preventDefault()
    take(images)
  }

  function hasFiles(event: DragEvent) {
    return event.dataTransfer.types.includes("Files")
  }

  function onDragEnter(event: DragEvent) {
    if (!hasFiles(event)) return
    event.preventDefault()
    depth.current += 1
    setDragOver(true)
  }

  function onDragOver(event: DragEvent) {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
  }

  function onDragLeave(event: DragEvent) {
    if (!hasFiles(event)) return
    depth.current = Math.max(0, depth.current - 1)
    if (depth.current === 0) setDragOver(false)
  }

  function onDrop(event: DragEvent) {
    if (!hasFiles(event)) return
    event.preventDefault()
    depth.current = 0
    setDragOver(false)
    take(imageFilesFromTransfer(event.dataTransfer))
  }

  return {
    dragOver,
    openPicker: () => inputRef.current?.click(),
    onPaste,
    dragProps: { onDragEnter, onDragOver, onDragLeave, onDrop },
    inputProps: {
      ref: inputRef,
      type: "file" as const,
      multiple: true,
      accept: MEDIA_ACCEPT,
      className: "sr-only",
      tabIndex: -1,
      "aria-hidden": true as const,
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        const files = [...(event.currentTarget.files ?? [])]
        event.currentTarget.value = ""
        take(files)
      },
    },
  }
}
