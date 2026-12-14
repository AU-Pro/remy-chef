import { useRef, useState } from "react"
import { Ellipsis, Monitor, Moon, Redo2, Sun, Undo2 } from "lucide-react"
import type { Settings } from "@remy/shared"
import { isMac } from "@/app/use-hotkeys"
import { useWorkbench } from "@/app/workbench-state"
import { useHistoryState } from "@/lib/history"
import { DockSwitchIcon, WorkbenchSettingsIcon } from "@/components/scenes/rubber-hose-icons"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useTheme } from "@/components/theme"

export const themes = [
  ["system", "跟随系统", Monitor],
  ["light", "浅色", Sun],
  ["dark", "深色", Moon],
] as const

export function DockMoreMenu({ collapsed, mobile }: { collapsed: boolean; mobile: boolean }) {
  const { settings, change } = useTheme()
  const { setPrefsOpen, historyScope, prepareHistory, runHistory } = useWorkbench()
  const history = useHistoryState(historyScope)
  const [saving, setSaving] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const right = settings.navDock === "right"
  return (
    <DropdownMenu onOpenChange={async (open) => {
      if (!open) return
      setSaving(true)
      await prepareHistory()
      setSaving(false)
    }}>
      <Tooltip>
        <TooltipTrigger
          delay={300}
          render={
            <DropdownMenuTrigger
              ref={trigger}
              render={<button type="button" className="dock-row" aria-label="更多" />}
            />
          }
        >
          <span className="dock-axis"><span className="dock-icon"><Ellipsis aria-hidden /></span></span>
          <span className="dock-label">更多</span>
        </TooltipTrigger>
        {collapsed && (
          <TooltipContent side={right ? "left" : "right"} sideOffset={8}>更多</TooltipContent>
        )}
      </Tooltip>
      <DropdownMenuContent
        side={mobile ? "top" : right ? "left" : "right"}
        sideOffset={mobile ? 4 : 16}
        align={mobile ? "start" : "end"}
        className="w-72 max-w-(--available-width)"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>主题</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={settings.theme}
            onValueChange={(v) => change({ theme: v as Settings["theme"] })}
          >
            {themes.map(([value, label, Glyph]) => (
              <DropdownMenuRadioItem key={value} value={value}>
                <Glyph />
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          {([
            ["undo", "撤销", Undo2, isMac() ? "⌘Z" : "Ctrl+Z"],
            ["redo", "重做", Redo2, isMac() ? "⇧⌘Z" : "Ctrl+Shift+Z"],
          ] as const).map(([direction, action, Icon, shortcut]) => {
            const entry = saving ? null : history?.[direction]
            return (
              <DropdownMenuItem key={direction} disabled={!entry} onClick={() => runHistory(direction, entry?.id)}>
                <Icon aria-hidden />
                <span className="truncate">{action}{entry && " " + entry.label}</span>
                <DropdownMenuShortcut className="shrink-0">{shortcut}</DropdownMenuShortcut>
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => change({ navDock: right ? "left" : "right" })}>
          <DockSwitchIcon />
          {mobile && "桌面浮栏"}{right ? "停靠到左侧" : "停靠到右侧"}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => {
          // The menu item unmounts. Give the settings dialog a persistent return target.
          trigger.current?.focus({ preventScroll: true })
          setPrefsOpen(true)
        }}>
          <WorkbenchSettingsIcon />
          工作台设置
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
