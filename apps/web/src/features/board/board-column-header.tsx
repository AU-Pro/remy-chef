import { GripVertical, MoreHorizontal, Pencil, Trash2 } from "lucide-react"
import { stageNames, type Column } from "@remy/shared"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Badge } from "@/components/reui/badge"
import { KanbanColumn, KanbanColumnHandle } from "@/components/reui/kanban"
import { laneStyle } from "./board-colors"

export function BoardColumnHeader({
  column,
  count,
  canEdit,
  preview = false,
  edit,
  remove,
}: {
  column: Column
  count: number
  canEdit: boolean
  preview?: boolean
  edit: (column: Column) => void
  remove: (column: Column) => void
}) {
  const bindings = column.boundStages.map((stage) => stageNames[stage]).join("、")
  const body = (
    <div className="flex min-h-8 items-center gap-2 px-1">
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-(--lane-title)" />
      <span className="truncate text-sm font-semibold text-(--lane-title)">{column.name}</span>
      <Badge variant="outline" className="tabular-nums">{count}</Badge>
      {canEdit && !preview && (
        <span className="ml-auto flex items-center">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button type="button" size="icon-xs" variant="ghost" aria-label={column.name + " 泳道操作"} />}
            >
              <MoreHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-36">
              <DropdownMenuItem onClick={() => edit(column)}>
                <Pencil />
                编辑
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => remove(column)}>
                <Trash2 />
                删除
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <KanbanColumnHandle
            className="touch-none [@media(hover:none)]:opacity-100"
            render={<Button type="button" size="icon-xs" variant="ghost" aria-label={"拖动列" + column.name} />}
          >
            <GripVertical />
          </KanbanColumnHandle>
        </span>
      )}
    </div>
  )
  if (preview) {
    return (
      <div className="board-col" data-column-preview inert aria-hidden="true" style={laneStyle(column.colorToken)}>
        {body}
        {bindings && <p className="truncate px-1 text-xs text-muted-foreground">{bindings}</p>}
      </div>
    )
  }
  return (
    <KanbanColumn
      value={column.id}
      data-column-id={column.id}
      className="board-col pointer-events-auto shrink-0"
      style={laneStyle(column.colorToken)}
    >
      {body}
    </KanbanColumn>
  )
}
