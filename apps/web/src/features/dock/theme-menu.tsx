import { Monitor, Moon, Sun } from "lucide-react"
import type { Settings } from "@remy/shared"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useTheme } from "@/components/theme"

export const themes = [
  ["system", "跟随系统", Monitor],
  ["light", "浅色", Sun],
  ["dark", "深色", Moon],
] as const

export function ThemeMenu({
  side,
  tipSide,
  collapsed,
}: {
  side: "left" | "right"
  tipSide: "left" | "right"
  collapsed?: boolean
}) {
  const { settings, resolvedTheme, change } = useTheme()
  const Icon = resolvedTheme === "dark" ? Moon : Sun
  const trigger = (
    <DropdownMenuTrigger
      render={<button type="button" className="dock-row" aria-label="主题" />}
    >
      <span className="dock-axis"><span className="dock-icon"><Icon /></span></span>
      <span className="dock-label">主题</span>
    </DropdownMenuTrigger>
  )
  return (
    <DropdownMenu>
      {collapsed ? (
        <Tooltip>
          <TooltipTrigger delay={300} render={trigger} />
          <TooltipContent side={tipSide} sideOffset={8}>主题</TooltipContent>
        </Tooltip>
      ) : (
        trigger
      )}
      <DropdownMenuContent
        side="top"
        align={side === "right" ? "end" : "start"}
        className="w-40"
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
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
