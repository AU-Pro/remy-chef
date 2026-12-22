import type { ComponentProps, ReactNode } from "react"
import {
  DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor,
  useDndContext, useDraggable, useDroppable, useSensor, useSensors,
  type Announcements, type CollisionDetection, type KeyboardCoordinateGetter,
} from "@dnd-kit/core"
import { useCombinedRefs } from "@dnd-kit/utilities"
import { ProjectIdentity } from "@/components/project-identity"
import type { ProjectRow } from "./board-matrix"

const announcements: Announcements = {
  onDragStart: ({ active }) => "正在移动" + active.data.current?.project.name,
  onDragOver: ({ over }) => over ? "第 " + (over.data.current?.index + 1) + " 位" : "已移出看板",
  onDragEnd: ({ over }) => over ? "已放在第 " + (over.data.current?.index + 1) + " 位" : "已取消排序",
  onDragCancel: () => "已取消排序",
}

function ProjectPreview() {
  const { active, over } = useDndContext()
  const source = active?.data.current
  if (!source) return null
  const target = over?.data.current
  return (
    <div data-project-preview aria-hidden className="flex h-full items-center gap-2 bg-card pl-2 text-xs">
      <ProjectIdentity project={source.project} />
      {!target ? "松开取消" : source.index !== target.index && (
        <span className="truncate text-muted-foreground">
          移至「{target.project.name}」{target.index < source.index ? "之前" : "之后"}
        </span>
      )}
    </div>
  )
}

export function ProjectSort({ ids, onMove, onDragState, children }: {
  ids: string[]
  onMove: (from: string, to: string) => void
  onDragState: (dragging: boolean) => void
  children: ReactNode
}) {
  const nextHeader: KeyboardCoordinateGetter = (event, { context, currentCoordinates }) => {
    if (event.code !== "ArrowUp" && event.code !== "ArrowDown") return
    event.preventDefault()
    const index = ids.indexOf(String(context.over?.id))
    const next = ids[index + (event.code === "ArrowUp" ? -1 : 1)]
    const target = context.droppableRects.get(next)
    const preview = context.collisionRect
    if (!target || !preview) return
    // Keyboard collisions use the preview's center, even when the header wraps.
    return { x: currentCoordinates.x, y: target.top + (target.height - preview.height) / 2 }
  }
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: nextHeader, scrollBehavior: "auto" }),
  )

  // Cross a header to insert above/below it. A tall stack of cards never moves the threshold.
  const collide: CollisionDetection = ({ active, droppableRects, droppableContainers, pointerCoordinates, collisionRect }) => {
    const board = droppableContainers[0]?.node.current?.closest("[data-board-scroll]")
    if (pointerCoordinates && board) {
      const { x, y } = pointerCoordinates
      const bounds = board.getBoundingClientRect()
      if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return []
    }
    const y = pointerCoordinates?.y ?? collisionRect.top + collisionRect.height / 2
    const start = ids.indexOf(String(active.id))
    if (start < 0) return []
    let position = start
    for (const [index, id] of ids.entries()) {
      const rect = droppableRects.get(id)
      if (!rect) continue
      if (index < start && y <= rect.bottom) return [{ id }]
      if (index > start && y >= rect.top) position = index
    }
    return [{ id: ids[position] }]
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collide}
      autoScroll={{ threshold: { x: 0, y: 0.15 } }}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable: "按空格或回车开始排序，上下方向键选择位置，再按空格或回车确认，按 Esc 取消。",
        },
      }}
      onDragStart={() => onDragState(true)}
      onDragCancel={() => onDragState(false)}
      onDragEnd={({ active, over }) => {
        onDragState(false)
        if (over && active.id !== over.id) onMove(String(active.id), String(over.id))
      }}
    >
      {children}
      <DragOverlay
        dropAnimation={null}
        transition="none"
        className="pointer-events-none"
        modifiers={[({ transform }) => ({ ...transform, x: 0 })]}
      >
        <ProjectPreview />
      </DragOverlay>
    </DndContext>
  )
}

function isControl(target: EventTarget) {
  return target instanceof Element && target.closest("button, a, input, select, textarea, [role=button]")
}

export function ProjectHeader({ row, sortIndex, dragging, ...props }: ComponentProps<"header"> & {
  row: ProjectRow
  sortIndex?: number
  dragging: boolean
}) {
  const sortable = sortIndex !== undefined
  const options = { id: row.key, disabled: !sortable, data: { project: row.project, index: sortIndex } }
  const drag = useDraggable({ ...options, attributes: { role: "group", roleDescription: "可排序项目" } })
  const drop = useDroppable(options)
  const header = useCombinedRefs(drag.setNodeRef, drop.setNodeRef, drag.setActivatorNodeRef)
  const insertion = sortable && drop.isOver && !drag.isDragging
    ? (sortIndex < drag.active?.data.current?.index ? "before" : "after")
    : undefined
  return (
    <header
      {...props}
      ref={header}
      inert={dragging && !drag.isDragging}
      data-project-drop={insertion}
      data-dragging={drag.isDragging || undefined}
      {...(sortable && {
        ...drag.attributes,
        "data-project-drag-handle": row.key,
        "aria-label": "排序项目 · " + row.project?.name,
        "aria-keyshortcuts": "Space Enter ArrowUp ArrowDown Escape",
        onMouseDown: (event) => {
          if (!isControl(event.target)) drag.listeners?.onMouseDown(event)
        },
        onTouchStart: (event) => {
          if (!isControl(event.target)) drag.listeners?.onTouchStart(event)
        },
        onKeyDown: (event) => drag.listeners?.onKeyDown(event),
      })}
    />
  )
}
