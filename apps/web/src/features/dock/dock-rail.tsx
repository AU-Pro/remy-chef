import type { ReactNode } from "react"
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Columns3,
  NotebookPen,
  PanelsTopLeft,
  Settings2,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip"
import { useTheme } from "@/components/theme"
import { useWorkbench } from "@/app/workbench-state"
import { modKey } from "@/app/use-hotkeys"
import { useScratchpad } from "@/features/scratchpad/use-scratchpad"
import { WorkspacePicker } from "./workspace-picker"
import { ProjectMenu } from "./project-menu"
import { ThemeMenu } from "./theme-menu"
import { FrameNavigator, RequirementFocusList } from "./frame-navigator"

export function DockRail({ mobile = false, dismiss }: { mobile?: boolean; dismiss?: () => void }) {
  const wb = useWorkbench()
  const { change } = useTheme()
  const store = useScratchpad()
  const right = !mobile && wb.dock.side === "right"
  const collapsed = !mobile && wb.dock.collapsed
  const tipSide = right ? "left" : "right"
  const switchLabel = right ? "停靠到左侧" : "停靠到右侧"

  function row(
    label: string,
    icon: ReactNode,
    onClick: () => void,
    active?: boolean,
    suffix?: ReactNode,
  ) {
    return (
      <Tooltip>
        <TooltipTrigger
          delay={300}
          render={
            <button
              type="button"
              className="dock-row"
              aria-label={label}
              aria-pressed={active}
              onClick={onClick}
            />
          }
        >
          <span className="dock-axis">
            <span className="dock-icon">{icon}</span>
          </span>
          <span className="dock-label">
            {label} {suffix}
          </span>
        </TooltipTrigger>
        {collapsed && (
          <TooltipContent side={tipSide} sideOffset={8}>
            {label}
          </TooltipContent>
        )}
      </Tooltip>
    )
  }
  const avatar = <img src="/brand/remy-icon.png" alt="" width="32" height="32" />
  return (
    <div className="dock-grid" data-side={right ? "right" : "left"} data-collapsed={collapsed}>
      <div className="dock-head">
        <span className="dock-axis">
          {collapsed ? (
            <Tooltip>
              <TooltipTrigger
                delay={300}
                render={
                  <button
                    type="button"
                    aria-label="展开工作台导航"
                    onClick={() => change({ navCollapsed: false })}
                  />
                }
              >
                {avatar}
              </TooltipTrigger>
              <TooltipContent side={tipSide} sideOffset={8}>
                展开工作台导航
              </TooltipContent>
            </Tooltip>
          ) : (
            avatar
          )}
        </span>
        <div
          inert={collapsed}
          className="dock-label flex flex-1 items-center justify-between gap-2 px-2"
        >
          <strong>Remy</strong>
          {!mobile && (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="折叠浮栏"
              onClick={() => change({ navCollapsed: true })}
            >
              {right ? <ChevronRight /> : <ChevronLeft />}
            </Button>
          )}
        </div>
      </div>
      <div className="dock-middle">
        {row(
          "菜品设计台",
          <PanelsTopLeft />,
          () => {
            dismiss?.()
            wb.setView("canvas")
          },
          wb.view === "canvas",
        )}
        {row(
          "后厨看板",
          <Columns3 />,
          () => {
            dismiss?.()
            wb.setView("board")
          },
          wb.view === "board",
        )}
        {row(
          "MD 写入板",
          <NotebookPen />,
          () => {
            dismiss?.()
            wb.toggleScratchpad()
          },
          wb.scratchpad.open,
          <small aria-label={store.unsynced() ? "有未同步草稿" : undefined}>
            {store.list().filter((d) => d.status === "active").length} · {modKey()} J
          </small>,
        )}
        <div inert={collapsed} className="dock-context dock-label flex flex-col gap-3 p-4">
          <span className="text-xs text-muted-foreground">工作空间</span>
          <div className="flex items-center gap-1">
            <WorkspacePicker
              projects={wb.projects}
              value={wb.space}
              onValueChange={wb.switchSpace}
              className="flex-1"
            />
            <ProjectMenu />
          </div>
          {wb.view === "canvas" ? <FrameNavigator /> : <RequirementFocusList />}
        </div>
      </div>
      <div className="dock-footer">
        <ThemeMenu side={wb.dock.side} tipSide={tipSide} collapsed={collapsed} />
        {!mobile &&
          row(switchLabel, <ArrowLeftRight />, () => change({ navDock: right ? "left" : "right" }))}
        {row("工作台设置", <Settings2 />, () => wb.setPrefsOpen(true))}
      </div>
    </div>
  )
}
