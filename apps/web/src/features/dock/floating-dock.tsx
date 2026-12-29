import { useLayoutEffect, useRef, useState } from "react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"
import { dockHidden, dockWidth, useNarrow, useWorkbench } from "@/app/workbench-state"
import { cancelBrush, getPaintState } from "@/app/use-card-paint"
import { PromptProvider, RemyAvatar } from "@/components/common"
import { useScratchpad } from "@/features/scratchpad/use-scratchpad"
import { DockRail } from "./dock-rail"

function DockBody({ dismiss }: { dismiss?: () => void }) {
  const { cryoOpen } = useWorkbench()
  const body = useRef<HTMLDivElement>(null)
  const wasOpen = useRef(false)
  useLayoutEffect(() => {
    if (cryoOpen === wasOpen.current) return
    wasOpen.current = cryoOpen
    const label = cryoOpen ? "返回工作台导航" : "冷藏室"
    body.current?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.focus({ preventScroll: true })
  }, [cryoOpen])

  return (
    <div ref={body} className={cn("flex h-full min-h-0 flex-col", dismiss && !cryoOpen && "pt-8")}>
      <DockRail mobile={!!dismiss} dismiss={dismiss} />
    </div>
  )
}

function MobileDock() {
  const wb = useWorkbench()
  const [open, setOpen] = useState(wb.cryoOpen)
  const store = useScratchpad()
  // TaskLaunch is nested in the Sheet. Only sibling dialogs need the Sheet to yield focus.
  const layered = Boolean(wb.prefsOpen || (wb.convertId && store.server.has(wb.convertId)))
  return (
    <Sheet
      open={open}
      modal={!layered}
      disablePointerDismissal={layered}
      onOpenChange={(v) => {
        if (!v && layered) return
        if (!v) wb.setCryoOpen(false)
        setOpen(v)
      }}
    >
      <SheetTrigger render={
        <Button type="button" size="icon-lg" variant="outline" aria-label="打开工作台导航"
          className="absolute right-3 bottom-3 z-30" />
      }>
        <RemyAvatar size={32} />
      </SheetTrigger>
      <SheetContent side="bottom" inert={layered} showCloseButton={!wb.cryoOpen}
        className="data-[side=bottom]:h-[85dvh]"
        onKeyDownCapture={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return
          if (!getPaintState().brush) return
          event.preventDefault()
          event.stopPropagation()
          cancelBrush()
        }}>
        <SheetHeader className="sr-only">
          <SheetTitle>工作台导航</SheetTitle>
          <SheetDescription>切换工作空间、视图与设置</SheetDescription>
        </SheetHeader>
        <PromptProvider>
          <DockBody dismiss={() => setOpen(false)} />
        </PromptProvider>
      </SheetContent>
    </Sheet>
  )
}

export function FloatingDock({ drawerOpen }: { drawerOpen: boolean }) {
  const wb = useWorkbench()
  const narrow = useNarrow()
  if (narrow) return drawerOpen ? null : <MobileDock />
  const hidden = dockHidden(wb, drawerOpen)
  const { side, collapsed } = wb.dock
  return (
    <nav
      aria-label="工作台导航"
      data-side={side}
      data-collapsed={collapsed}
      inert={hidden}
      hidden={hidden}
      style={{ width: dockWidth(wb) }}
      className="workbench-dock absolute top-3 z-30"
    >
      <DockBody />
    </nav>
  )
}
