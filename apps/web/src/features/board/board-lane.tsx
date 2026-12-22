import type { ReactNode } from "react"
import { GripVertical, MoreHorizontal, Pencil, Trash2 } from "lucide-react"
import { NewTaskIcon } from "@/components/scenes/rubber-hose-icons"
import { cn } from "cn"
import { stageNames, type Column } from "@remy/shared"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty"
import {
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { Badge } from "@/components/reui/badge"
import {
  KanbanColumn,
  KanbanColumnContent,
  KanbanColumnHandle,
} from "@/components/reui/kanban"
import { laneStyle } from "./board-colors"
import type { BoardDensity } from "./use-board-density"

export function BoardLane({
  column,
  count,
  mini,
  canEdit,
  preview = false,
  previewScrollTop = 0,
  showHeader = true,
  density = "standard",
  edit,
  remove,
  add,
  children,
}: {
  column: Column
  count: number
  mini: boolean
  preview?: boolean
  previewScrollTop?: number
  showHeader?: boolean
  density?: BoardDensity
  canEdit: boolean
  edit: (c: Column) => void
  remove: (c: Column) => void
  add?: () => void
  children: ReactNode
}) {
  const c = column
  const width = mini ? "w-[256px]" : "board-col"
  const lane = cn(
    "lane flex min-h-0 flex-col overflow-y-auto overscroll-y-contain pt-1 pb-1.5 *:shrink-0",
    mini || density === "compact" ? "gap-1" : "gap-2",
  )
  const bindings = c.boundStages.map((stage) => stageNames[stage]).join("、")
  const description = c.subtitle || bindings
  const header = showHeader && (
    <FrameHeader className="shrink-0 gap-0.5">
      <div className="flex min-h-7 items-center gap-2">
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full bg-(--lane-title)"
        />
        <FrameTitle className="truncate text-(--lane-title)">{c.name}</FrameTitle>
        <Badge variant="outline" className="tabular-nums">
          {count}
        </Badge>
        {canEdit && !preview && (
          <span className="ml-auto flex items-center">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={c.name + " 泳道操作"}
                  />
                }
              >
                <MoreHorizontal />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-36">
                <DropdownMenuItem onClick={() => edit(c)}>
                  <Pencil />
                  编辑
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => remove(c)}>
                  <Trash2 />
                  删除
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <KanbanColumnHandle
              className="touch-none [@media(hover:none)]:opacity-100"
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={"拖动列" + c.name}
                />
              }
            >
              <GripVertical />
            </KanbanColumnHandle>
          </span>
        )}
      </div>
      {!mini && description && (
        <FrameDescription className="truncate text-xs" title={bindings ? "绑定阶段 · " + bindings : description}>
          {description}
        </FrameDescription>
      )}
    </FrameHeader>
  )
  const cards = (
    <>
      {children}
      {count === 0 && (
        <FramePanel fit className="border-dashed bg-transparent">
          <Empty className="gap-2">
            <EmptyHeader>
              <EmptyDescription className="text-xs">暂无 Task</EmptyDescription>
            </EmptyHeader>
            {add && (
              <Button type="button" size="xs" variant="ghost" disabled={preview} onClick={add}>
                <NewTaskIcon className="size-3.5" />
                新建
              </Button>
            )}
          </Empty>
        </FramePanel>
      )}
    </>
  )
  if (preview) return (
    <div className={cn(width, "grid h-full grid-rows-1")} data-column-preview inert aria-hidden="true">
      <Frame spacing={density === "compact" ? "xs" : "sm"} style={laneStyle(c.colorToken)} className="min-h-0">
        {header}
        <div className={lane} ref={(el) => { if (el) el.scrollTop = previewScrollTop }}>{cards}</div>
      </Frame>
    </div>
  )
  return (
    <KanbanColumn
      value={c.id}
      data-column-id={c.id}
      render={<Frame spacing={density === "compact" ? "xs" : "sm"} style={laneStyle(c.colorToken)} />}
      className={cn("board-lane pointer-events-auto min-h-0 shrink-0", width)}
    >
      {header}
      <KanbanColumnContent
        value={c.id}
        data-lane-scroll={c.id}
        className={lane}
        role="group"
        aria-label={c.name + "任务列表"}
      >
        {cards}
      </KanbanColumnContent>
    </KanbanColumn>
  )
}
