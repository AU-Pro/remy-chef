import { useEffect, useId, useRef, useState } from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { FileInput, Wand2, X } from "lucide-react"
import { act } from "@/lib/api"
import { Separator } from "@/components/ui/separator"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Frame, FramePanel } from "@/components/reui/frame"
import { BrandButton, Failure, Loading } from "@/components/common"
import { CornerScene } from "@/components/scenes/corner-scene"
import { reveal } from "@/app/motion"
import { dockHidden, useNarrow, useWorkbench } from "@/app/workbench-state"
import { DraftEditor } from "./draft-editor"
import { useScratchpad } from "./use-scratchpad"

type LoadState = { drawerOpen: boolean; loaded: boolean; error: Error | null; retry: () => unknown }

function NotebookBinding() {
  const pattern = "wire" + useId()
  const loop = "M8 10C7 5 8 3 11 3S15 5 15 9V15"
  return (
    <svg className="notebook-binding" aria-hidden="true" focusable="false">
      <defs>
        <pattern id={pattern} patternUnits="userSpaceOnUse" width="24" height="20">
          <rect x="12" y="12.5" width="6" height="5" rx="2.5" fill="var(--binding-hole)" />
          <g fill="none" strokeLinecap="round">
            <path d={loop} stroke="var(--binding-wire)" strokeWidth="2.5" />
            <path d={loop} stroke="var(--scene-steel)" strokeWidth="1" />
          </g>
        </pattern>
      </defs>
      <rect width="100%" height="20" fill={`url(#${pattern})`} />
    </svg>
  )
}

function ScratchpadBody({ loaded, error, retry, drawerOpen, narrow }: LoadState & { narrow: boolean }) {
  const wb = useWorkbench()
  const store = useScratchpad()
  const filePicker = useRef<HTMLInputElement>(null)
  const pid = wb.space === "none" ? null : wb.space
  const available = error ? !navigator.onLine : loaded
  const active = available ? store.activeFor(pid) : null
  const [creationError, setCreationError] = useState<Error | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!wb.scratchpad.open || !available || active) return
    let live = true
    setCreationError(null)
    void store.ensurePage(pid).catch((e) => {
      if (live) setCreationError(e)
    })
    return () => {
      live = false
    }
  }, [store, pid, active?.id, available, wb.scratchpad.open, attempt])
  const state = active && store.state(active.id)
  const leading = !narrow && wb.dock.side === "left" && dockHidden(wb, drawerOpen) && (
    <BrandButton onClick={() => wb.toggleScratchpad(false)} />
  )
  const trailing = (
    <>
      <Separator orientation="vertical" className="my-auto h-5" />
      <Button type="button" size="icon-sm" variant="ghost" aria-label="关闭草稿簿"
        onClick={() => wb.toggleScratchpad(false)}>
        <X />
      </Button>
    </>
  )
  const appendMarkdown = active && store.view(active.id)?.bodyMd.trim()
  const footer = (
    <footer className="notebook-footer flex shrink-0 items-center justify-between gap-2 border-t pt-2">
      <input
        hidden
        type="file"
        ref={filePicker}
        accept=".md,.markdown,text/markdown"
        aria-label="选择 Markdown 文件"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ""
          if (!file || !active) return
          void act(async () => {
            if (!/\.(md|markdown)$/i.test(file.name)) throw Error("请选择 Markdown 文件")
            const text = await file.text()
            const page = store.view(active.id)
            if (!page || !text.trim()) throw Error("没有可导入的正文")
            const append = page.bodyMd.trim().length > 0
            store.edit(active.id, {
              bodyMd: append ? page.bodyMd + "\n\n" + text : text,
              title: !append && page.title === "未命名草稿"
                ? file.name.replace(/\.(md|markdown)$/i, "") || page.title
                : page.title,
            })
          })
        }}
      />
      <Button type="button" size="sm" variant="outline"
        title={appendMarkdown ? "把文件内容追加到草稿末尾" : "从本地文件导入草稿"}
        disabled={!active || state === "conflict" || state === "missing"}
        onClick={() => filePicker.current?.click()}>
        <FileInput data-icon="inline-start" aria-hidden />{appendMarkdown ? "追加 Markdown" : "导入 Markdown"}
      </Button>
      <CornerScene kind="scratchpad" className="w-24" />
      <Button type="button" size="sm" className="remy-key-btn"
        disabled={!active || !store.server.has(active.id) || active.id.startsWith("local_") || state === "conflict" || state === "missing"}
        onClick={() => active && wb.setConvertId(active.id)}>
        <Wand2 />转换为节点
      </Button>
    </footer>
  )
  return (
    <Frame variant="ghost" spacing="sm"
      className="@container size-full min-h-0 [--frame-px:0] [--frame-py:0] [--frame-gap:0] [--frame-panel-radius:var(--frame-radius)] bg-transparent">
      <div className="notebook-layout">
        <FramePanel className="notebook-paper flex min-h-0 min-w-0 flex-col">
          <NotebookBinding />
          {active ? (
            <DraftEditor key={active.id} draft={active} recovery={store.recoveryFor(pid)}
              leading={leading} trailing={trailing} footer={footer} />
          ) : (
            <>
              <div className="flex items-center gap-2">
                {leading}
                <span className="flex-1 font-medium">草稿簿</span>
                {trailing}
              </div>
              <div className="min-h-0 flex-1 overflow-auto py-3">
                {error && !available ? <Failure error={error} retry={retry} />
                  : creationError ? <Failure error={creationError} retry={() => setAttempt((a) => a + 1)} />
                  : <Loading label="正在读取草稿" />}
              </div>
              {footer}
            </>
          )}
        </FramePanel>
      </div>
    </Frame>
  )
}

export function ScratchpadPanel(props: LoadState) {
  const wb = useWorkbench()
  const narrow = useNarrow()
  const reduced = useReducedMotion()
  const store = useScratchpad()
  if (narrow) {
    const layered = Boolean(wb.prefsOpen || (wb.convertId && store.server.has(wb.convertId)))
    return (
      <Sheet
        open={wb.scratchpad.open}
        modal={!layered}
        onOpenChange={(v) => {
          if (!v && layered) return
          wb.toggleScratchpad(v)
        }}
      >
        <SheetContent side="bottom" showCloseButton={false} className="bg-transparent shadow-none data-[side=bottom]:h-[88dvh] data-[side=bottom]:border-t-0">
          <SheetHeader className="sr-only">
            <SheetTitle>草稿簿</SheetTitle>
            <SheetDescription>草稿会先存在本机，再同步到工作台。</SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 p-2">
            <ScratchpadBody key={wb.space} narrow={narrow} {...props} />
          </div>
        </SheetContent>
      </Sheet>
    )
  }
  return (
    <AnimatePresence>
      {wb.scratchpad.open && (
        <motion.aside
          key="scratchpad"
          aria-label="草稿簿"
          className="absolute top-(--panel-top) bottom-3 left-3 z-20 flex w-(--notebook-width) max-w-(--panel-max-width)"
          {...reveal(reduced, { x: -8 })}
        >
          <ScratchpadBody key={wb.space} narrow={narrow} {...props} />
        </motion.aside>
      )}
    </AnimatePresence>
  )
}
