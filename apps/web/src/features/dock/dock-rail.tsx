import { RemyAvatar } from "@/components/common"
import type { ReactNode } from "react"
import type { CryoSpace } from "@remy/shared"
import { useResource } from "@/lib/api"
import { CryoPanel } from "@/features/cryo/cryo-panel"
import { Badge } from "@/components/reui/badge"
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react"
import {
  FridgeIcon,
  KitchenBoardIcon,
  MenuCanvasIcon,
  MiniMapIcon,
  ScratchpadIcon,
} from "@/components/scenes/rubber-hose-icons"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip"
import { useTheme } from "@/components/theme"
import { useWorkbench } from "@/app/workbench-state"
import { modKey } from "@/app/use-hotkeys"
import { useScratchpad } from "@/features/scratchpad/use-scratchpad"
import { WorkspacePicker } from "./workspace-picker"
import { ProjectMenu } from "./project-menu"
import { DockMoreMenu } from "./theme-menu"
import { FrameNavigator, RequirementFocusList } from "./frame-navigator"

export function DockRail({ mobile = false, dismiss }: { mobile?: boolean; dismiss?: () => void }) {
  const wb = useWorkbench()
  const { change } = useTheme()
  const store = useScratchpad()
  const cryo = useResource<CryoSpace>("/cryo")
  if (wb.cryoOpen) return (
    <>
      <CryoPanel query={cryo} dismiss={dismiss} />
      <div className="dock-footer mx-4 mb-3">
        <DockMoreMenu collapsed={false} mobile={mobile} />
      </div>
    </>
  )
  const notices = cryo.data ? cryo.data.suggestions.length + cryo.data.nodes.filter((item) => item.reminder).length : 0
  const right = !mobile && wb.dock.side === "right"
  const collapsed = !mobile && wb.dock.collapsed
  const tipSide = right ? "left" : "right"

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
  const avatar = <RemyAvatar size={40} />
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
          className="dock-label flex flex-1 items-center justify-between gap-2"
        >
          <strong>Remy</strong>
          {!mobile && (
            <Button
              type="button"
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
          <MenuCanvasIcon />,
          () => {
            dismiss?.()
            wb.setView("canvas")
          },
          wb.view === "canvas",
        )}
        {row(
          "后厨看板",
          <KitchenBoardIcon />,
          () => {
            dismiss?.()
            wb.setView("board")
          },
          wb.view === "board",
        )}
        {row(
          "草稿簿",
          <ScratchpadIcon />,
          () => {
            dismiss?.()
            wb.toggleScratchpad()
          },
          wb.scratchpad.open,
          <small aria-label={store.unsynced() ? "有未同步草稿" : undefined}>
            {store.list().filter((d) => d.status === "active").length} · {modKey()} J
          </small>,
        )}
        {row(
          "冷藏室",
          <FridgeIcon />,
          () => wb.setCryoOpen(true),
          false,
          notices ? <Badge variant="info-light">{notices}</Badge> : null,
        )}
        <div inert={collapsed} className="dock-context dock-label flex flex-col gap-3">
          <span className="text-xs text-muted-foreground">工作空间</span>
          <div className="flex items-center gap-1">
            <WorkspacePicker
              size="default"
              projects={wb.projects}
              value={wb.space}
              onValueChange={wb.switchSpace}
              className="flex-1"
            />
            <ProjectMenu />
          </div>
          {wb.view === "canvas" ? <FrameNavigator key={wb.space} dismiss={dismiss} /> : <RequirementFocusList dismiss={dismiss} />}
        </div>
      </div>
      <div className="dock-footer">
        {wb.view === "canvas" && row("小地图", <MiniMapIcon />, () => wb.setMiniMap(!wb.miniMap), wb.miniMap)}
        <Tooltip>
          <TooltipTrigger
            delay={300}
            render={
              <a className="dock-row" href="/guide" target="_blank" rel="noopener noreferrer"
                aria-label="操作指南" aria-description="在新标签页打开" />
            }
          >
            <span className="dock-axis">
              <span className="dock-icon">
                <img className="rh-art" src="/scenes/stage/plan.png" alt="" />
              </span>
            </span>
            <span className="dock-label flex items-center gap-1">
              操作指南 <ArrowUpRight className="size-4 text-muted-foreground" aria-hidden />
            </span>
          </TooltipTrigger>
          <TooltipContent side={tipSide} sideOffset={8}>在新标签页打开操作指南</TooltipContent>
        </Tooltip>
        <DockMoreMenu collapsed={collapsed} mobile={mobile} />
      </div>
    </div>
  )
}
