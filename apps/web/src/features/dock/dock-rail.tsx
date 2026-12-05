import type { ReactElement, ReactNode } from "react"
import { Columns3, NotebookPen, PanelsTopLeft, Settings2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Kbd } from "@/components/ui/kbd"
import { Frame } from "@/components/reui/frame"
import { useTheme } from "@/components/theme"
import { useWorkbench } from "@/app/workbench-state"
import { modKey } from "@/app/use-hotkeys"
import { useScratchpad } from "@/features/scratchpad/use-scratchpad"

function RailButton({
  label,
  hint,
  side,
  children,
  ...props
}: {
  label: string
  hint?: ReactNode
  side: "left" | "right"
  children: ReactNode
} & Omit<React.ComponentProps<typeof Button>, "children">) {
  const trigger: ReactElement = (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      aria-label={label}
      {...props}
    />
  )
  return (
    <Tooltip>
      <TooltipTrigger render={trigger}>{children}</TooltipTrigger>
      <TooltipContent side={side === "right" ? "left" : "right"}>
        {label}
        {hint}
      </TooltipContent>
    </Tooltip>
  )
}

export function DockRail() {
  const wb = useWorkbench()
  const { change } = useTheme()
  const store = useScratchpad()
  const side = wb.dock.side
  const unsynced = store.unsynced()
  return (
    <Frame spacing="xs" className="items-center bg-float">
      <RailButton
        side={side}
        label="展开工作台导航"
        onClick={() => change({ navCollapsed: false })}
      >
        <img src="/brand/remy-icon.png" alt="" width="24" height="24" />
      </RailButton>
      <Separator className="my-0.5 w-6" />
      <RailButton
        side={side}
        label="菜单设计台"
        aria-pressed={wb.view === "canvas"}
        className="aria-pressed:bg-muted dark:aria-pressed:bg-muted/50"
        onClick={() => wb.setView("canvas")}
      >
        <PanelsTopLeft />
      </RailButton>
      <RailButton
        side={side}
        label="后厨看板"
        aria-pressed={wb.view === "board"}
        className="aria-pressed:bg-muted dark:aria-pressed:bg-muted/50"
        onClick={() => wb.setView("board")}
      >
        <Columns3 />
      </RailButton>
      <RailButton
        side={side}
        label="MD 写入板"
        hint={<Kbd>{modKey()} J</Kbd>}
        aria-pressed={wb.scratchpad.open}
        className="relative aria-pressed:bg-muted dark:aria-pressed:bg-muted/50"
        onClick={() => wb.toggleScratchpad()}
      >
        <NotebookPen />
        {unsynced && (
          <span
            aria-hidden
            className="absolute top-1 right-1 size-1.5 rounded-full bg-warning"
          />
        )}
      </RailButton>
      <Separator className="my-0.5 w-6" />
      <RailButton
        side={side}
        label="工作台设置"
        onClick={() => wb.setPrefsOpen(true)}
      >
        <Settings2 />
      </RailButton>
    </Frame>
  )
}
