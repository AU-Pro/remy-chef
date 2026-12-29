import { ChevronDown, Frame as FrameIcon, Hand, ImagePlus, MousePointer2 } from "lucide-react"
import { ScratchpadIcon } from "@/components/scenes/rubber-hose-icons"
import { kindNames, type NodeKind } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Kbd } from "@/components/ui/kbd"
import { Frame, FramePanel } from "@/components/reui/frame"
import { modKey } from "@/app/use-hotkeys"
import { kindIcons } from "@/components/node-meta"

const more: NodeKind[] = ["proposal", "requirement", "task", "note"]

export function CreationBar({
  hand,
  setHand,
  create,
  addImages,
  scratchpad,
}: {
  hand: boolean
  setHand: (v: boolean) => void
  create: (kind: NodeKind | "frame") => void
  addImages: () => void
  scratchpad: () => void
}) {
  return (
    <Frame spacing="xs" className="creation-tray pointer-events-auto bg-float" role="group" aria-label="画布创建工具">
      <FramePanel className="flex items-center gap-1">
        <ToggleGroup
          aria-label="画布指针模式"
          size="sm"
          value={[hand ? "hand" : "pointer"]}
          onValueChange={(v) => {
            if (v[0]) setHand(v[0] === "hand")
          }}
        >
          <Tooltip>
            <TooltipTrigger
              render={<ToggleGroupItem value="pointer" aria-label="框选" />}
            >
              <MousePointer2 />
            </TooltipTrigger>
            <TooltipContent>框选 · 拖动空白处多选</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={<ToggleGroupItem value="hand" aria-label="手形平移" />}
            >
              <Hand />
            </TooltipTrigger>
            <TooltipContent>手形平移 · 也可按住空格</TooltipContent>
          </Tooltip>
        </ToggleGroup>
        <Separator orientation="vertical" className="mx-0.5 my-auto h-4" />
        <Button type="button" size="sm" className="remy-key-btn" onClick={() => create("idea")}>
          <kindIcons.idea />
          议题
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button type="button" size="sm" variant="ghost" />}
          >
            新建
            <ChevronDown data-icon="inline-end" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="center" className="w-40">
            <DropdownMenuGroup>
              <DropdownMenuLabel>节点</DropdownMenuLabel>
              {more.map((kind) => {
                const Icon = kindIcons[kind]
                return (
                  <DropdownMenuItem key={kind} onClick={() => create(kind)}>
                    <Icon />
                    {kindNames[kind]}
                  </DropdownMenuItem>
                )
              })}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={addImages}>
              <ImagePlus aria-hidden />
              图片
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => create("frame")}>
              <FrameIcon />
              矩形框
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Separator orientation="vertical" className="mx-0.5 my-auto h-4" />
        <Button type="button" size="sm" variant="ghost" onClick={scratchpad} aria-keyshortcuts="Control+J Meta+J">
          <ScratchpadIcon />
          <span className="@max-[21rem]/tools:sr-only">草稿簿</span>
          <Kbd className="max-sm:hidden @max-[30rem]/tools:hidden">{modKey()} J</Kbd>
        </Button>
      </FramePanel>
    </Frame>
  )
}
