import { createContext, useEffect, useEffectEvent, useRef, useState } from "react"
import { MEDIA_ACCEPT, type CanvasImage, type MediaUrl } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { api, client } from "@/lib/api"
import type { Point } from "@/lib/geometry"
import { trackWrite } from "@/lib/history"
import { imageFilesFromTransfer, uploadFile, validateImageFile } from "@/lib/media"
import { canvasPath } from "@/lib/use-canvas"

export const CanvasImagePlacement = createContext<((index: number) => Point) | null>(null)

type Upload = {
  file: File
  point: Point
  url?: MediaUrl
  error?: string
  invalid: boolean
}

export function useCanvasImageInput(space: string, position: (index: number) => Point) {
  const input = useRef<HTMLInputElement>(null)
  const [jobs, setJobs] = useState<Upload[]>([])
  const pending = useRef(0)
  const replace = useRef<Upload | null>(null)

  async function send(job: Upload) {
    pending.current++
    try {
      job.url ??= await uploadFile(job.file)
      await api<CanvasImage>("/canvas/images", "POST", {
        projectId: space === "none" ? null : space, url: job.url, ...job.point,
      }, { scope: space })
      await client.invalidateQueries({ queryKey: [canvasPath(space)], exact: true })
      setJobs((old) => old.filter((item) => item !== job))
    } finally {
      pending.current--
    }
  }

  function upload(job: Upload) {
    void trackWrite(space, send(job)).catch((error) => {
      const message = error instanceof Error ? error.message : "上传图片失败"
      setJobs((old) => old.map((item) => item === job ? { ...job, error: message } : item))
    })
  }

  function add(files: File[]) {
    const batch = files.map((file, index) => {
      const error = validateImageFile(file)
      return { file, point: position(index + pending.current), error, invalid: !!error }
    })
    setJobs((old) => [...old, ...batch])
    for (const job of batch) if (!job.invalid) upload(job)
  }

  return {
    add,
    open: () => {
      replace.current = null
      input.current?.click()
    },
    busy: jobs.some((job) => !job.error),
    field: (
      <input ref={input} type="file" hidden multiple accept={MEDIA_ACCEPT} aria-label="添加画布图片"
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])]
          const oldJob = replace.current
          if (oldJob && files.length) setJobs((old) => old.filter((job) => job !== oldJob))
          replace.current = null
          add(files)
          event.currentTarget.value = ""
        }} />
    ),
    status: jobs.length > 0 && (
      <div className="flex min-w-0 flex-col gap-2 text-xs" aria-live="polite">
        {jobs.map((job, index) => {
          const name = job.file.name || "截图"
          const retry = job.invalid ? "重新选图" : "重试"
          return (
            <div key={index} role="status" className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="min-w-0 truncate">{name}</span>
              {job.error ? (
                <>
                  <span>{job.error}</span>
                  <Button type="button" size="xs" variant="outline" aria-label={retry + " " + name}
                    onClick={() => {
                      if (job.invalid) {
                        replace.current = job
                        input.current?.click()
                        return
                      }
                      const next = { ...job, error: undefined }
                      setJobs((old) => old.map((item) => item === job ? next : item))
                      upload(next)
                    }}>
                    {retry}
                  </Button>
                  <Button type="button" size="xs" variant="ghost" aria-label={"关闭 " + name}
                    onClick={() => setJobs((old) => old.filter((item) => item !== job))}>
                    关闭
                  </Button>
                </>
              ) : <><Skeleton className="size-6" />正在添加图片…</>}
            </div>
          )
        })}
      </div>
    ),
  }
}

export function useCanvasPaste(active: boolean, add: (files: File[]) => void) {
  const paste = useEffectEvent((event: ClipboardEvent) => {
    if (!active || event.defaultPrevented || !event.clipboardData) return
    const target = event.target
    if (target instanceof Element && target !== document.body &&
      (!target.closest(".react-flow, .canvas-tools") || target.closest(
        'input,textarea,select,[contenteditable],[role="textbox"],.editor-preview,[data-slot="popover-content"]',
      ))) return
    if (document.querySelector('.dialog-shell[data-open],[data-slot="sheet-content"][data-open],[role="menu"][data-open],[role="listbox"][data-open],[data-slot="popover-content"][data-open]')) return
    const files = imageFilesFromTransfer(event.clipboardData).filter((file) => file.type.startsWith("image/"))
    if (files.length) {
      event.preventDefault()
      add(files)
    }
  })
  useEffect(() => {
    const listener = (event: ClipboardEvent) => paste(event)
    window.addEventListener("paste", listener)
    return () => window.removeEventListener("paste", listener)
  }, [])
}
