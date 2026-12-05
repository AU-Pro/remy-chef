import { Monitor, Moon, Sun } from "lucide-react"
import type { Settings } from "@remy/shared"
import { Button } from "@/components/ui/button"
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

export function ThemeMenu({ side }: { side: "left" | "right" }) {
  const { settings, resolvedTheme, change } = useTheme()
  const Icon = resolvedTheme === "dark" ? Moon : Sun
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="主题"
                />
              }
            />
          }
        >
          <Icon />
        </TooltipTrigger>
        <TooltipContent side="top">主题</TooltipContent>
      </Tooltip>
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
