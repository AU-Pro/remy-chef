import { useCallback, useEffect, useLayoutEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react"
import {
  applyNodeChanges,
  type Node,
  type NodeChange,
  type OnNodeDrag,
  type ReactFlowInstance,
} from "@xyflow/react"
import type { Canvas, Frame, LayoutPatch } from "@remy/shared"
import { hitFrame, movedMembers, type Point } from "@/lib/geometry"
import { CARD } from "./flow-node-card"
import type { FrameGeometry } from "./canvas-frame-node"

type Moving = { id: string; position: Point }

export function createGestureOverlay() {
  const nodes = new Map<string, { x: number; y: number; canvasFrameId: string | null }>()
  const frames = new Map<string, FrameGeometry>()
  const images = new Map<string, Point>()
  const clear = () => {
    nodes.clear()
    frames.clear()
    images.clear()
  }
  return {
    frames,
    record(patch: Omit<LayoutPatch, "space">) {
      for (const n of patch.nodes) nodes.set(n.id, { x: n.x, y: n.y, canvasFrameId: n.frameId })
      for (const image of patch.images ?? []) images.set(image.id, { x: image.x, y: image.y })
      for (const f of patch.frames) frames.set(f.id, { x: f.x, y: f.y, width: f.width, height: f.height })
    },
    apply(data: Canvas): Canvas {
      if (!nodes.size && !frames.size && !images.size) return data
      return {
        ...data,
        images: data.images?.map((image) => ({ ...image, ...images.get(image.id) })),
        nodes: data.nodes.map((n) => {
          const p = nodes.get(n.id)
          return p ? { ...n, x: p.x, y: p.y, canvasFrameId: p.canvasFrameId } : n
        }),
        frames: data.frames.map((f) => {
          const p = frames.get(f.id)
          return p ? { ...f, ...p } : f
        }),
      }
    },
    /** Keep confirmed geometry until React delivers the updated canvas; clear immediately only on failure. */
    settled(ok: boolean | void, hasPending: boolean) {
      if (ok === false && !hasPending) clear()
    },
    sync(hasPending: boolean) {
      if (!hasPending) clear()
    },
  }
}

/** Drag and arrow-key moves: frames carry their members, keyboard nudges batch into one versioned save. */
export function useCanvasGestures<T extends Node>({
  data,
  flow,
  setItems,
  layout,
  onSelect,
  pending,
  flushNudges,
  resetLayout,
  invalidateUndo,
  gesturePositions,
}: {
  data: Canvas
  flow: ReactFlowInstance<T>
  setItems: Dispatch<SetStateAction<T[]>>
  layout: (patch: Omit<LayoutPatch, "space">) => Promise<boolean | void>
  gesturePositions: RefObject<Map<string, Point>>
  pending: Set<Promise<Canvas>>
  flushNudges: RefObject<(() => void) | null>
  resetLayout?: number
  invalidateUndo: () => void
  onSelect: () => void
}) {
  const start = useRef<Canvas | null>(null)
  const overlay = useRef(createGestureOverlay())
  const inFlightFrames = useRef(overlay.current.frames)
  const keyboard = useRef<{
    base: Canvas
    moved: Map<string, Moving>
    timer?: ReturnType<typeof setTimeout>
    save?: () => void
  } | null>(null)
  useLayoutEffect(() => {
    const save = () => keyboard.current?.save?.()
    flushNudges.current = save
    return () => {
      save()
      flushNudges.current = null
    }
  }, [flushNudges])
  useEffect(() => {
    overlay.current.sync(pending.size > 0)
  }, [data, pending, resetLayout])

  const liveBase = (): Canvas => overlay.current.apply(data)

  const commitGesture = useCallback((patch: Omit<LayoutPatch, "space">) => {
    overlay.current.record(patch)
    void layout(patch).then(
      (ok) => overlay.current.settled(ok, pending.size > 0),
      () => overlay.current.settled(false, pending.size > 0),
    )
  }, [layout, pending])

  const resize = useCallback((frame: Frame, geometry: FrameGeometry) => {
    commitGesture({
      frames: [{ id: frame.id, ...geometry, expectedLayoutRevision: frame.layoutRevision }],
      nodes: [],
    })
  }, [commitGesture])

  const gesture = (base: Canvas, moving: Moving[]) => {
    const deltas = new Map<string, Point>(),
      explicit = new Map<string, Point>()
    const frames: LayoutPatch["frames"] = []
    const images: NonNullable<LayoutPatch["images"]> = []
    for (const item of moving) {
      const image = base.images?.find((v) => v.id === item.id)
      if (image) {
        images.push({ id: image.id, ...item.position, expectedLayoutRevision: image.layoutRevision })
        continue
      }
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
      images,
      frames,
      positions: movedMembers(base.nodes, deltas, explicit),
      deltas,
    }
  }

  const movementPatch = ({
    base,
    positions,
    images,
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
    return { frames, nodes, images: images.length ? images : undefined }
  }

  const preview = (movement: ReturnType<typeof gesture>) => {
    const positions = new Map(movement.positions)
    for (const image of movement.images) positions.set(image.id, { x: image.x, y: image.y })
    for (const frame of movement.frames) positions.set(frame.id, { x: frame.x, y: frame.y })
    gesturePositions.current = positions
    setItems((old) =>
      old.map((i) =>
        positions.has(i.id) ? { ...i, position: positions.get(i.id)! } : i,
      ),
    )
  }

  const onNodeDragStart = () => {
    invalidateUndo()
    start.current = liveBase()
  }
  const onNodeDrag: OnNodeDrag<T> = (_, item, all) => {
    if (!start.current) return
    const moving = all.length ? all : [item]
    preview(gesture(start.current, moving))
  }
  const onNodeDragStop: OnNodeDrag<T> = (_, item, all) => {
    if (!start.current) return
    gesturePositions.current = new Map()
    commitGesture(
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
      invalidateUndo()
      keyboard.current ??= { base: liveBase(), moved: new Map() }
      const batch = keyboard.current
      for (const item of nudges) batch.moved.set(item.id, item)
      const movement = gesture(batch.base, [...batch.moved.values()])
      preview(movement)
      const patch = movementPatch(movement)
      batch.save = () => {
        clearTimeout(batch.timer)
        keyboard.current = null
        gesturePositions.current = new Map()
        commitGesture(patch)
      }
      clearTimeout(batch.timer)
      batch.timer = setTimeout(batch.save, 180)
    }
    if (changes.some((change) => change.type === "select")) onSelect()
  }

  async function flush() {
    keyboard.current?.save?.()
    const writes = await Promise.allSettled([...pending])
    for (const result of writes) if (result.status === "rejected") throw result.reason
  }

  return { flush, resize, inFlightFrames, onNodeDragStart, onNodeDrag, onNodeDragStop, onNodesChange }
}
