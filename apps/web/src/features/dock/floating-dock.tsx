import { useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { PANEL, useNarrow, useWorkbench } from "@/app/workbench-state"
import { PromptProvider } from "@/components/common"
import { DockRail } from "./dock-rail"

function MobileDock() {
  const wb = useWorkbench()
  const [open, setOpen] = useState(false)
  const layered = Boolean(wb.prefsOpen || wb.convertId)
  return (
    <>
      <Button
        type="button"
        size="icon-lg"
        variant="outline"
        aria-label="打开工作台导航"
        className="absolute right-3 bottom-3 z-30"
        onClick={() => setOpen(true)}
      >
        <img src="/brand/remy-icon.png" alt="" width="24" height="24" />
      </Button>
      <Sheet
        open={open}
        modal={!layered}
        onOpenChange={(v) => {
          if (!v && layered) return
          setOpen(v)
        }}
      >
        <SheetContent side="bottom" className="max-h-[85dvh]">
          <SheetHeader className="sr-only">
            <SheetTitle>工作台导航</SheetTitle>
            <SheetDescription>切换工作空间、视图与设置</SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 max-h-[80dvh] flex-col p-3 pt-10">
            <PromptProvider>
              <DockRail mobile dismiss={() => setOpen(false)} />
            </PromptProvider>
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}

export function FloatingDock() {
  const wb = useWorkbench()
  const narrow = useNarrow()
  if (narrow) return <MobileDock />
  const { side, collapsed, hidden } = wb.dock
  return (
    <nav
      aria-label="工作台导航"
      data-side={side}
      data-collapsed={collapsed}
      inert={hidden}
      hidden={hidden}
      style={{ width: collapsed ? PANEL.dock.rail : PANEL.dock.expanded }}
      className="workbench-dock absolute top-3 z-30"
    >
      <DockRail />
    </nav>
  )
}
