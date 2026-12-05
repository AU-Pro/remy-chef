import type { ReactNode } from "react"
import { GripVertical, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react"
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
import { Dot } from "@/components/common"

const dots: Record<NonNullable<Column["colorToken"]>, string> = {
  muted: "bg-muted-foreground/50",
  primary: "bg-primary",
  info: "bg-info",
  warning: "bg-warning",
  success: "bg-success",
  destructive: "bg-destructive",
}

export function BoardLane({
  column,
  count,
  mini,
  canEdit,
  edit,
  remove,
  add,
  children,
}: {
  column: Column
  count: number
  mini: boolean
  canEdit: boolean
  edit: (c: Column) => void
  remove: (c: Column) => void
  add?: () => void
  children: ReactNode
}) {
  const c = column
  return (
    <KanbanColumn
      value={c.id}
      render={<Frame spacing="sm" />}
      className={cn("shrink-0", mini ? "w-56" : "w-72")}
    >
      <FrameHeader className="gap-0.5">
        <div className="flex min-h-7 items-center gap-2">
          <span
            aria-hidden
            className={cn("size-2 shrink-0 rounded-full", dots[c.colorToken ?? "muted"])}
          />
          <FrameTitle className="truncate">{c.name}</FrameTitle>
          <Badge variant="outline" className="tabular-nums">
            {count}
          </Badge>
          {canEdit && (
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
        {!mini && (c.subtitle || c.boundStages.length > 0) && (
          <FrameDescription className="flex flex-col gap-0.5 text-xs">
            {c.subtitle && <span className="truncate">{c.subtitle}</span>}
            {c.boundStages.length > 0 && (
              <span className="flex flex-wrap items-center gap-1">
                绑定
                {c.boundStages.map((s, i) => (
                  <span key={s} className="flex items-center gap-1">
                    {i > 0 && <Dot />}
                    <span className="text-foreground/80">{stageNames[s]}</span>
                  </span>
                ))}
              </span>
            )}
          </FrameDescription>
        )}
      </FrameHeader>
      <KanbanColumnContent
        value={c.id}
        className={cn("lane flex flex-col gap-2", mini ? "min-h-20" : "min-h-32")}
      >
        {children}
        {count === 0 && (
          <FramePanel fit className="border-dashed bg-transparent shadow-none">
            <Empty className="gap-2 p-0">
              <EmptyHeader>
                <EmptyDescription className="text-xs">暂无 Task</EmptyDescription>
              </EmptyHeader>
              {add && (
                <Button type="button" size="xs" variant="ghost" onClick={add}>
                  <Plus />
                  新建
                </Button>
              )}
            </Empty>
          </FramePanel>
        )}
      </KanbanColumnContent>
    </KanbanColumn>
  )
}
