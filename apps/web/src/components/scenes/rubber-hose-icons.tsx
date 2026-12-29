import { cn } from "cn"
import type { NodeKind } from "@remy/shared"

type IconProps = { className?: string }

function icon(path: string) {
  return function StickerIcon({ className }: IconProps) {
    return (
      <img src={path + "-24.png"} srcSet={path + "-24.png 1x, " + path + "-48.png 2x"}
        width={18} height={18} alt="" aria-hidden="true" draggable={false} data-icon="inline-start"
        className={cn("rh-art size-4.5 shrink-0 select-none", className)} />
    )
  }
}

export const MenuCanvasIcon = icon("/icons/ui/menu-canvas")
export const KitchenBoardIcon = icon("/icons/ui/kitchen-board")
export const ScratchpadIcon = icon("/icons/ui/scratchpad")
export const MiniMapIcon = icon("/icons/ui/mini-map")
export const ThemeSunIcon = icon("/icons/ui/theme-sun")
export const ThemeMoonIcon = icon("/icons/ui/theme-moon")
export const DockSwitchIcon = icon("/icons/ui/dock-switch")
export const WorkbenchSettingsIcon = icon("/icons/ui/workbench-settings")
export const NewTaskIcon = icon("/icons/ui/new-task")
export const FridgeIcon = icon("/icons/ui/fridge")
export const SendT3Icon = icon("/icons/ui/send-t3")
export const LocateIcon = icon("/icons/ui/locate")
export const MoreIcon = icon("/icons/ui/more")
export const PaintBrushIcon = icon("/icons/ui/paint-brush")

export const kindIcons = {
  idea: icon("/icons/kind/kind-idea"),
  proposal: icon("/icons/kind/kind-proposal"),
  requirement: icon("/icons/kind/kind-requirement"),
  task: icon("/icons/kind/kind-task"),
  note: icon("/icons/kind/kind-note"),
} satisfies Record<NodeKind, ReturnType<typeof icon>>
