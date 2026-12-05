import { useState } from "react"
import { AnimatePresence, motion } from "motion/react"
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Columns3,
  NotebookPen,
  PanelsTopLeft,
  Settings2,
} from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  Frame,
  FrameFooter,
  FrameHeader,
  FramePanel,
} from "@/components/reui/frame"
import { Badge } from "@/components/reui/badge"
import { useTheme } from "@/components/theme"
import { FADE, SPRING } from "@/app/motion"
import { PANEL, useNarrow, useWorkbench, type View } from "@/app/workbench-state"
import { modKey } from "@/app/use-hotkeys"
import { useScratchpad } from "@/features/scratchpad/use-scratchpad"
import { WorkspacePicker } from "./workspace-picker"
import { ProjectMenu } from "./project-menu"
import { ThemeMenu } from "./theme-menu"
import { FrameNavigator, RequirementFocusList } from "./frame-navigator"
import { DockRail } from "./dock-rail"

const VERSION = "v0.6"

const Label = ({ children }: { children: string }) => (
  <span className="text-xs font-medium text-muted-foreground">{children}</span>
)

function DockPanel({ compact }: { compact?: boolean }) {
  const wb = useWorkbench()
  const { change } = useTheme()
  const store = useScratchpad()
  const side = wb.dock.side
  const openDrafts = store.list().filter((d) => d.status === "active").length
  const unsynced = store.unsynced()
  return (
    <Frame
      spacing="sm"
      className="max-h-full min-h-0 w-full overflow-y-auto overscroll-contain bg-float"
    >
      <FrameHeader className="flex-row items-center gap-2">
        <img
          src="/brand/remy-icon.png"
          alt=""
          width="28"
          height="28"
          className="shrink-0"
        />
        <span className="text-base font-semibold tracking-tight">Remy</span>
        <Badge variant="outline">{VERSION}</Badge>
        {!compact && (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="折叠浮栏"
            className="ml-auto"
            onClick={() => change({ navCollapsed: true })}
          >
            {side === "right" ? <ChevronRight /> : <ChevronLeft />}
          </Button>
        )}
      </FrameHeader>
      <FramePanel fit className="flex flex-col gap-2">
        <Label>工作空间</Label>
        <div className="flex items-center gap-1">
          <WorkspacePicker
            projects={wb.projects}
            value={wb.space}
            onValueChange={wb.switchSpace}
            className="flex-1"
          />
          <ProjectMenu />
        </div>
      </FramePanel>
      <FramePanel fit className="flex flex-col gap-2">
        <Label>视图</Label>
        <ToggleGroup
          aria-label="切换视图"
          variant="outline"
          size="sm"
          spacing={0}
          className="w-full"
          value={[wb.view]}
          onValueChange={(v) => {
            if (v[0]) wb.setView(v[0] as View)
          }}
        >
          <ToggleGroupItem value="canvas" className="flex-1">
            <PanelsTopLeft />
            菜单设计台
          </ToggleGroupItem>
          <ToggleGroupItem value="board" className="flex-1">
            <Columns3 />
            后厨看板
          </ToggleGroupItem>
        </ToggleGroup>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-pressed={wb.scratchpad.open}
          className="justify-start aria-pressed:bg-muted"
          onClick={() => wb.toggleScratchpad()}
        >
          <NotebookPen />
          MD 写入板
          <span className="ml-auto flex items-center gap-1">
            <Badge
              variant={unsynced ? "warning-light" : "outline"}
              className="tabular-nums"
              aria-label={unsynced ? "有未同步草稿" : openDrafts + " 篇进行中草稿"}
            >
              {openDrafts}
            </Badge>
            <Kbd>{modKey()} J</Kbd>
          </span>
        </Button>
      </FramePanel>
      <FramePanel fit>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={wb.view}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: FADE }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
          >
            {wb.view === "canvas" ? <FrameNavigator /> : <RequirementFocusList />}
          </motion.div>
        </AnimatePresence>
      </FramePanel>
      <FrameFooter className="flex-row items-center gap-1">
        <ThemeMenu side={side} />
        {!compact && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={side === "right" ? "停靠到左侧" : "停靠到右侧"}
                  onClick={() =>
                    change({ navDock: side === "right" ? "left" : "right" })
                  }
                />
              }
            >
              <ArrowLeftRight />
            </TooltipTrigger>
            <TooltipContent side="top">
              {side === "right" ? "停靠到左侧" : "停靠到右侧"}
            </TooltipContent>
          </Tooltip>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label="工作台设置"
          className="ml-auto"
          onClick={() => wb.setPrefsOpen(true)}
        >
          <Settings2 />
          设置
        </Button>
      </FrameFooter>
    </Frame>
  )
}

function MobileDock() {
  const [open, setOpen] = useState(false)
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
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="max-h-[85dvh]">
          <SheetHeader className="sr-only">
            <SheetTitle>工作台导航</SheetTitle>
            <SheetDescription>切换工作空间、视图与设置</SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 p-3 pt-10">
            <DockPanel compact />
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
    <motion.nav
      aria-label="工作台导航"
      data-side={side}
      inert={hidden}
      layout
      transition={SPRING}
      initial={false}
      style={{
        width: collapsed ? PANEL.dock.rail : PANEL.dock.expanded,
      }}
      className={cn(
        "absolute top-3 z-30 max-h-[calc(100dvh-1.5rem)]",
        side === "right" ? "right-3" : "left-3",
        hidden ? "hidden" : "flex",
      )}
    >
      {collapsed ? <DockRail /> : <DockPanel />}
    </motion.nav>
  )
}
