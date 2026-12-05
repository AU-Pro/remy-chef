import { useEffect, useRef, type Dispatch, type SetStateAction } from "react"
import {
  applyNodeChanges,
  type Node,
  type NodeChange,
  type OnNodeDrag,
  type ReactFlowInstance,
} from "@xyflow/react"
import type { Canvas, LayoutPatch } from "@remy/shared"
import { hitFrame, movedMembers, type Point } from "@/lib/geometry"
import { CARD } from "./flow-node-card"

type Moving = { id: string; position: Point }

/** Drag and arrow-key moves: frames carry their members, keyboard nudges batch into one versioned save. */
export function useCanvasGestures<T extends Node>({
  data,
  flow,
  setItems,
  layout,
  onSelect,
}: {
  data: Canvas
  flow: ReactFlowInstance<T>
  setItems: Dispatch<SetStateAction<T[]>>
  layout: (patch: Omit<LayoutPatch, "space">) => Promise<void>
  onSelect: (changes: { id: string; selected: boolean }[]) => void
}) {
  const start = useRef<Canvas | null>(null)
  const keyboard = useRef<{
    base: Canvas
    moved: Map<string, Moving>
    timer?: ReturnType<typeof setTimeout>
    save?: () => void
  } | null>(null)
  useEffect(() => () => keyboard.current?.save?.(), [])

  const gesture = (base: Canvas, moving: Moving[]) => {
    const deltas = new Map<string, Point>(),
      explicit = new Map<string, Point>()
    const frames: LayoutPatch["frames"] = []
    for (const item of moving) {
      const f = base.frames.find((v) => v.id === item.id)
      if (f) {
        deltas.set(f.id, { x: item.position.x - f.x, y: item.position.y - f.y })
        frames.push({
          id: f.id,
          ...item.position,
          width: f.width,
          height: f.height,
          expectedLayoutRevision: f.layoutRevision,
        })
      } else explicit.set(item.id, item.position)
    }
    return {
      base,
      frames,
      positions: movedMembers(base.nodes, deltas, explicit),
      deltas,
    }
  }

  const movementPatch = ({
    base,
    positions,
    frames,
    deltas,
  }: ReturnType<typeof gesture>) => {
    const movedFrames = base.frames.map((f) => ({
      ...f,
      ...frames.find((k) => k.id === f.id),
    }))
    const nodes = [...positions].map(([id, p]) => {
      const n = base.nodes.find((k) => k.id === id)!,
        s = flow.getNode(id)?.measured
      const frameId =
        n.canvasFrameId && deltas.has(n.canvasFrameId)
          ? n.canvasFrameId
          : hitFrame(movedFrames, {
              x: p.x + (s?.width ?? CARD.width) / 2,
              y: p.y + (s?.height ?? CARD.height) / 2,
            })
      return { id, ...p, frameId, expectedLayoutRevision: n.layoutRevision }
    })
    return { frames, nodes }
  }

  const preview = (positions: Map<string, Point>) =>
    setItems((old) =>
      old.map((i) =>
        positions.has(i.id) ? { ...i, position: positions.get(i.id)! } : i,
      ),
    )

  const onNodeDragStart = () => {
    start.current = data
  }
  const onNodeDrag: OnNodeDrag<T> = (_, item, all) => {
    if (!start.current) return
    preview(gesture(start.current, all.length ? all : [item]).positions)
  }
  const onNodeDragStop: OnNodeDrag<T> = (_, item, all) => {
    if (!start.current) return
    void layout(
      movementPatch(gesture(start.current, all.length ? all : [item])),
    )
    start.current = null
  }

  const onNodesChange = (changes: NodeChange<T>[]) => {
    setItems((old) => applyNodeChanges(changes, old))
    // React Flow emits a finished position change for keyboard nudges without a drag gesture.
    const nudges = changes.flatMap((c) =>
      c.type === "position" && c.dragging === false && c.position
        ? [{ id: c.id, position: c.position }]
        : [],
    )
    if (!start.current && nudges.length) {
      keyboard.current ??= { base: data, moved: new Map() }
      const batch = keyboard.current
      for (const item of nudges) batch.moved.set(item.id, item)
      const movement = gesture(batch.base, [...batch.moved.values()])
      preview(movement.positions)
      const patch = movementPatch(movement)
      batch.save = () => {
        clearTimeout(batch.timer)
        keyboard.current = null
        void layout(patch)
      }
      clearTimeout(batch.timer)
      batch.timer = setTimeout(batch.save, 180)
    }
    const selection = changes.flatMap((c) =>
      c.type === "select" ? [{ id: c.id, selected: c.selected }] : [],
    )
    if (selection.length) onSelect(selection)
  }

  return { onNodeDragStart, onNodeDrag, onNodeDragStop, onNodesChange }
}
