import { toast } from "sonner"
import { LayoutGrid } from "lucide-react"
import { Button } from "@/components/ui/button"
import { arrangeCanvas } from "@/lib/arrange"
import { publishCanvasSelection } from "@/lib/canvas-selection"
import { historyState, trackWrite, useHistoryState } from "@/lib/history"
import { useCanvas, canvasPath, beginLayoutSave } from "@/lib/use-canvas"
import { CanvasInspector } from "./canvas-inspector"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  getViewportForBounds,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useReactFlow,
  useStore,
  useNodesInitialized,
  type Edge as FlowEdge,
  type Viewport,
} from "@xyflow/react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import {
  CARD_ROW_HEIGHT,
  kindNames,
  mergePosition,
  type Canvas,
  type CanvasImage,
  type Edge,
  type LayoutPatch,
  type NodeKind,
  type WorkNode,
} from "@remy/shared"
import { act, api, ApiFailure, client, write } from "@/lib/api"
import { Blank, Failure, Loading, usePrompt } from "@/components/common"
import { useArchiveNode } from "@/features/inspector/node-actions"
import { cancelNodeUploads } from "@/lib/media"
import { useCanvasDelete } from "@/app/use-hotkeys"
import { reveal } from "@/app/motion"
import {
  coveredInsets,
  useNarrow,
  useWorkbench,
  type CanvasFocus, type NodeLink,
} from "@/app/workbench-state"
import {
  CARD,
  CanvasActionsContext,
  FlowNodeCard,
  type CanvasActions,
  type TileNode,
} from "./flow-node-card"
import { CanvasFrameNode, type FrameNode } from "./canvas-frame-node"
import { Frame, FramePanel } from "@/components/reui/frame"
import { CanvasImageNode, ImagePreview, imageSize, type ImageNode } from "./canvas-image"
import { CanvasImagePlacement, useCanvasImageInput, useCanvasPaste } from "./image-upload"
import { RequirementDialog, type RequirementAction } from "./requirement-dialog"
import { CreationBar } from "./creation-bar"
import { MergePreview, canMerge } from "./merge-preview"
import { SelectionBar, type EvolutionOp } from "./selection-bar"
import { CanvasControls } from "./canvas-controls"
import { useMotionAllowed } from "@/components/scenes/scene"
import { CanvasEffects, RecipeRemy, type Burst } from "./canvas-effects"
import { KitchenEdge, edgeFlows, isExecuting } from "./kitchen-edge"
import { useCanvasGestures } from "./use-canvas-gestures"
import { exitBrush, usePaintState } from "@/app/use-card-paint"

type Item = TileNode | FrameNode | ImageNode
const nodeTypes = { tile: FlowNodeCard, frame: CanvasFrameNode, image: CanvasImageNode }
const layoutWrites = new Map<string, Promise<Canvas>>()
const edgeTypes = { kitchen: KitchenEdge }
const defaultZoom = 0.9
const px = (n: number) => `${Math.round(n)}px` as const

type SurfaceProps = { inspector: NodeLink | null; drawerOpen: boolean; onCrowded: (id: string | null) => void }
export function MenuDesignCanvas(props: SurfaceProps) {
  const { space, view } = useWorkbench()
  const q = useCanvas(space, { enabled: view === "canvas" })
  return q.error && !q.data ? (
    <div className="grid h-full place-items-center p-6">
      <div className="w-full max-w-md">
        <Failure error={q.error} retry={q.refetch} />
      </div>
    </div>
  ) : !q.data ? (
    <div className="grid h-full place-items-center">
      <Loading label="正在载入菜品设计台" className="w-80" />
    </div>
  ) : (
    <ReactFlowProvider>
      <Surface data={q.data} {...props} />
      {q.error && (
        <div className="absolute top-(--header-h) left-(--inset-l) z-10">
          <Failure error={q.error} retry={q.refetch} />
        </div>
      )}
    </ReactFlowProvider>
  )
}

function edgeStyle(e: Edge): Partial<FlowEdge> {
  if (e.relation === "merge" || e.relation === "derive")
    return {
      style: { stroke: "var(--brand)", strokeWidth: 1.5 },
      markerEnd: { type: MarkerType.ArrowClosed, color: "var(--brand)" },
    }
  return {
    style: {
      stroke: "var(--muted-foreground)",
      strokeWidth: 1.25,
      strokeDasharray: e.relation === "split" ? "6 4" : "1.5 4",
      strokeLinecap: "round",
    },
  }
}

const topicKinds: NodeKind[] = ["idea", "proposal"]
export function resolveFocus(f: CanvasFocus, data: Canvas, mounted: ReadonlySet<string>) {
  const available = new Set([...data.frames, ...data.nodes, ...(data.images ?? [])].map((item) => item.id))
  const ids = f.ids ?? data.nodes
    .filter((n) =>
      f.kind === "topic"
        ? topicKinds.includes(n.nodeKind)
        : n.nodeKind === "requirement",
    )
    .map((n) => n.id)
  return ids.every((id) => available.has(id) && mounted.has(id)) ? ids : null
}

function Surface({ data, inspector, drawerOpen, onCrowded }: { data: Canvas } & SurfaceProps) {
  const wb = useWorkbench()
  const narrow = useNarrow()
  const { space } = wb
  const ask = usePrompt()
  const archiveNode = useArchiveNode()
  const reduced = useReducedMotion()
  const flow = useReactFlow<Item>()
  const width = useStore((s) => s.width)
  const height = useStore((s) => s.height)
  const zoomAllowsFx = useStore((s) => s.transform[2] >= 0.6)
  const measured = useNodesInitialized()
  const [moving, setMoving] = useState(false)
  const [dragging, setDragging] = useState(false)
  const painting = !!usePaintState().brush
  // fitView also triggers onMoveStart and a delayed onMoveEnd. It isn't a drag.
  const paneGesture = useStore((s) => s.userSelectionActive || s.paneDragging)
  const connecting = useStore((s) => s.connection.inProgress || s.connectionClickStartHandle !== null)
  const motionAllowed = useMotionAllowed()
  const fxEnabled = zoomAllowsFx && motionAllowed && !moving && !dragging && !connecting
  const epoch = useRef(0)
  const burstId = useRef(0)
  const [plopping, setPlopping] = useState(() => new Set<string>())
  const [bursts, setBursts] = useState<Burst[]>([])
  const [edgeSelection, setEdgeSelection] = useState(() => new Set<string>())
  const executing = useMemo(() => new Set(data.nodes.filter(isExecuting).map((n) => n.id)), [data.nodes])
  useLayoutEffect(() => {
    if (!fxEnabled) {
      epoch.current++
      setBursts([])
      setPlopping(new Set())
    }
  }, [fxEnabled])
  const [previewImage, setPreviewImage] = useState<CanvasImage | null>(null)
  const [requirement, setRequirement] = useState<RequirementAction | null>(null)
  const [hand, setHand] = useState(false)
  const marquee = useRef(false)
  const [items, setItems] = useState<Item[]>([])
  const selection = useMemo(() => new Set(items.filter((item) => item.selected).map((item) => item.id)), [items])
  const [titleRequest, setTitleRequest] = useState<{ id: string; seq: number } | null>(null)
  const surface = useRef<HTMLDivElement>(null)
  const [resetLayout, resetPreview] = useState(0)
  useLayoutEffect(() => {
    if (!wb.arrivals.length) return
    const ready = new Set(items.map((item) => item.id))
    const ids = wb.arrivals.filter((id) => ready.has(id))
    if (!ids.length) return
    if (fxEnabled) setPlopping((old) => new Set([...old, ...ids]))
    wb.consumeArrivals(ids)
  }, [wb.arrivals, wb.consumeArrivals, items, fxEnabled])
  const burst = (kind: Burst["kind"], point: { x: number; y: number }, token: number) => {
    if (surface.current?.dataset.fxEnabled !== "true" || token !== epoch.current) return
    const rect = surface.current.getBoundingClientRect()
    const effect = { id: ++burstId.current, kind, x: point.x - rect.x, y: point.y - rect.y }
    setBursts((old) => [...old, effect])
  }
  const tiles = items.filter((item): item is TileNode => item.type === "tile")
  const selected = data.nodes.filter((n) => selection.has(n.id))
  const selectedFrames = data.frames.filter((f) => selection.has(f.id))
  const selectedImages = (data.images ?? []).filter((image) => selection.has(image.id))
  const onlyFrame = !selectedImages.length && !selected.length && selectedFrames.length === 1 ? selectedFrames[0] : null
  useLayoutEffect(() => {
    if (wb.view === "canvas") {
      publishCanvasSelection(selection)
    }
  }, [selection, data, wb.view])
  useLayoutEffect(() => () => { publishCanvasSelection([]) }, [space, wb.view])

  const selectOnly = useCallback((ids: string[]) => {
    const next = new Set(ids)
    setItems((old) => old.map((item) => ({ ...item, selected: next.has(item.id) })))
    setEdgeSelection(new Set())
  }, [])
  const pid = space === "none" ? null : space

  const generation = useRef(0)
  const undoId = useHistoryState(space)?.undo?.id
  const arrangeId = useRef<string | undefined>(undefined)
  const undoRevisions = useRef<Map<string, number> | null>(null)
  const undoToast = useRef<string | number | undefined>(undefined)
  const busy = useRef(false)
  const pending = useRef(new Set<Promise<Canvas>>()).current
  const invalidateUndo = useCallback(() => {
    generation.current++
    arrangeId.current = undefined
    undoRevisions.current = null
    if (undoToast.current !== undefined) toast.dismiss(undoToast.current)
    undoToast.current = undefined
  }, [])
  useLayoutEffect(() => invalidateUndo, [invalidateUndo, space, wb.view, wb.historyScope])
  useEffect(() => {
    const undo = undoRevisions.current
    if (!undo) return
    if (arrangeId.current !== undoId) return invalidateUndo()
    const revisions = new Map([...data.nodes, ...data.frames].map((item) => [item.id, item.layoutRevision]))
    if ([...undo].some(([id, revision]) => revisions.get(id) !== revision)) invalidateUndo()
  }, [data, invalidateUndo, undoId])
  const ownRevisions = useRef(new Map<string, { from: number; to: number }>())
  const commitLayout = useCallback((
    patch: Omit<LayoutPatch, "space">,
    ticket?: number,
  ) => {
    const key = [canvasPath(space)]
    const latest = () => layoutWrites.get(space) === save
    const rebase = <T extends { id: string; expectedLayoutRevision: number }>(item: T) => {
      const own = ownRevisions.current.get(item.id)
      if (ticket === undefined && own && item.expectedLayoutRevision >= own.from && item.expectedLayoutRevision < own.to)
        return { ...item, expectedLayoutRevision: own.to }
      return item
    }
    const run = async () => {
      await client.cancelQueries({ queryKey: key, exact: true })
      const nodes = patch.nodes.map(rebase)
      const frames = patch.frames.map(rebase)
      const images = patch.images?.map(rebase)
      const before = client.getQueryData(key)
      const applySnapshot = beginLayoutSave(space)
      const needsSnapshot = () =>
        (ticket !== undefined && generation.current !== ticket) || client.getQueryData(key) !== before
      let saved: Canvas
      try {
        saved = await api<Canvas>("/canvas/layout", "PATCH", { space, nodes, frames, images }, {
          scope: space,
          onHistory: (state) => {
            if (ticket === generation.current) arrangeId.current = state.undo?.id
          },
        })
      } catch (error) {
        if (latest()) {
          try {
            const snapshot = error instanceof ApiFailure && error.code === "revision_conflict" && !needsSnapshot()
              ? error.details as Canvas : await api<Canvas>(key[0])
            if (latest()) applySnapshot(snapshot)
          } finally {
            if (latest()) resetPreview((k) => k + 1)
          }
        }
        throw error
      }
      for (const item of [...nodes, ...frames, ...(images ?? [])]) {
        const own = ownRevisions.current.get(item.id)
        const from = own?.to === item.expectedLayoutRevision ? own.from : item.expectedLayoutRevision
        ownRevisions.current.set(item.id, { from, to: item.expectedLayoutRevision + 1 })
      }
      if (latest()) {
        await client.cancelQueries({ queryKey: key, exact: true })
        // A superseded arrange may have landed before another writer moved the same cards.
        const snapshot = needsSnapshot() ? await api<Canvas>(key[0]) : saved
        if (latest()) applySnapshot(snapshot)
      }
      return saved
    }
    const previous = layoutWrites.get(space)
    const save: Promise<Canvas> = (previous ?? Promise.resolve()).then(run, run).finally(() => {
      if (latest()) layoutWrites.delete(space)
    })
    layoutWrites.set(space, save)
    return trackWrite(space, save)
  }, [space])
  const layout = useCallback(async (patch: Omit<LayoutPatch, "space">) => {
    invalidateUndo()
    const save = commitLayout(patch)
    pending.add(save)
    try {
      await save
      return true
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "布局保存失败")
      return false
    } finally {
      pending.delete(save)
    }
  }, [commitLayout, invalidateUndo, pending])
  const gesturePositions = useRef(new Map<string, { x: number; y: number }>())
  const restored = useRef(wb.historyRevision)
  useLayoutEffect(() => {
    if (restored.current === wb.historyRevision) return
    restored.current = wb.historyRevision
    invalidateUndo()
    ownRevisions.current.clear()
    gesturePositions.current.clear()
    selectOnly([])
    setTitleRequest(null)
    resetPreview((k) => k + 1)
  }, [wb.historyRevision, invalidateUndo, selectOnly])
  const gestures = useCanvasGestures<Item>({
    data, flow, setItems, layout, pending, resetLayout, invalidateUndo, gesturePositions,
    flushNudges: wb.flushNudges,
    onSelect: () => cancelFocus(),
  })
  const { resize, inFlightFrames } = gestures
  useEffect(() => {
    setItems((old) => {
      const previous = new Map(old.map((i) => [i.id, i]))
      const memberCounts = new Map<string, number>()
      for (const { canvasFrameId } of data.nodes) {
        if (canvasFrameId) memberCounts.set(canvasFrameId, (memberCounts.get(canvasFrameId) ?? 0) + 1)
      }
      const top = Math.max(0, ...data.frames.map((f) => f.zIndex)) + 1
      return [
        ...data.frames.map((frame): FrameNode => {
          const f = { ...frame, ...inFlightFrames.current.get(frame.id) }
          return {
            id: f.id,
            type: "frame",
            position: gesturePositions.current.get(f.id) ?? { x: f.x, y: f.y },
            width: f.width,
            height: f.height,
            style: { width: f.width, height: f.height, pointerEvents: "none" },
            zIndex: f.zIndex,
            dragHandle: ".frame-handle",
            data: {
              frame: f,
              members: memberCounts.get(f.id) ?? 0,
              resize, resizeStart: invalidateUndo,
            },
            selected: previous.get(f.id)?.selected,
          }
        }),
        ...(data.images ?? []).map((image): ImageNode => ({
          id: image.id,
          type: "image",
          position: gesturePositions.current.get(image.id) ?? { x: image.x, y: image.y },
          style: { width: imageSize.width },
          zIndex: top,
          ariaLabel: "画布图片",
          connectable: false,
          data: { image },
          selected: previous.get(image.id)?.selected,
        })),
        ...data.nodes.map(
          (n): TileNode => ({
            id: n.id,
            type: "tile",
            position: gesturePositions.current.get(n.id) ?? { x: n.x, y: n.y },
            style: { width: CARD.width },
            zIndex: top,
            data: { n, progress: data.progress[n.id], executing: executing.has(n.id) },
            measured: previous.get(n.id)?.measured,
            selected: previous.get(n.id)?.selected,
          }),
        ),
      ]
    })
  }, [data, resize, inFlightFrames, resetLayout, executing, invalidateUndo])

  const side = coveredInsets(wb, narrow, width || window.innerWidth, drawerOpen)
  const focused = useRef<number | null>(null)
  const applied = useRef<number | null>(null)
  const cancelFocus = () => {
    if (wb.focus && wb.focus.space === space && focused.current !== wb.focus.seq) {
      focused.current = wb.focus.seq
      wb.finishCanvasFocus(wb.focus.seq)
    }
  }
  useEffect(() => {
    const f = wb.focus
    if (wb.view !== "canvas" || !f || f.space !== space || focused.current === f.seq) return
    const ids = resolveFocus(f, data, new Set(items.map((item) => item.id)))
    if (!ids) return
    if (!ids.length) {
      wb.finishCanvasFocus(f.seq)
      return
    }
    if (f.select && applied.current !== f.seq) {
      applied.current = f.seq
      selectOnly(ids)
    }
    if (!measured || width <= side.left + side.right + 48 || height <= wb.headerHeight + 96) return
    if (ids.some((id) => {
      const size = flow.getInternalNode(id)?.measured
      return !size?.width || !size.height
    })) return
    focused.current = f.seq
    wb.finishCanvasFocus(f.seq)
    const transfer = ids.length === 1 ? wb.transfer.forTask("canvas", ids[0]) : null
    const duration = reduced || transfer ? 0 : 300
    if (f.mergePreview) {
      const bounds = flow.getNodesBounds(ids)
      // Selection and dispatch both follow canvas order, even for a reordered suggestion.
      const sources = data.nodes.filter((node) => ids.includes(node.id))
      const target = mergePosition(sources, data.nodes)
      const preview = {
        ...bounds,
        width: target.x + CARD.width - bounds.x,
        height: Math.max(bounds.height, target.y + CARD.height - bounds.y),
      }
      const viewport = getViewportForBounds(preview, width, height, 0.15, 1, {
        top: px(wb.headerHeight), bottom: px(narrow ? 176 : 136),
        left: px(side.left + 24), right: px(side.right + 24),
      })
      void flow.setViewport(viewport, { duration })
      return
    }
    void flow.fitView({
      nodes: ids.map((id) => ({ id })),
      maxZoom: ids.length > 1 ? 1 : 1.1,
      padding: {
        top: px(wb.headerHeight),
        bottom: px(96),
        left: px(side.left + 24),
        right: px(side.right + 24),
      },
      duration,
    }).then(() => transfer?.ready())
  }, [space, wb.view, wb.transfer, wb.focus, wb.finishCanvasFocus, wb.headerHeight, selectOnly, items, measured, width, height, side.left, side.right, data, flow, reduced, narrow])

  const initialViewport = useMemo(() => {
    try {
      return JSON.parse(
        localStorage.getItem("remy.viewport." + space) ?? "null",
      ) as Viewport | null
    } catch {
      return null
    }
  }, [space])
  function rememberViewport(viewport: Viewport) {
    localStorage.setItem("remy.viewport." + space, JSON.stringify(viewport))
  }
  async function fitCanvas() {
    await flow.fitView({ padding: fitPadding, maxZoom: 1.1 })
    // Programmatic fits do not emit the gesture's onMoveEnd event.
    rememberViewport(flow.getViewport())
  }
  const [fitOnOpen] = useState(() => !initialViewport && !wb.focus)
  const fitPadding = { top: px(wb.headerHeight), bottom: px(96), left: px(side.left + 24), right: px(side.right + 24) }
  // React Flow copies a changed prop over the options of any queued, targeted fit.
  const [initialFitOptions] = useState(() => {
    // For a dense workspace, start with one readable group. The fit control
    // still zooms out to the full map and a saved viewport always wins.
    const first = data.frames.length > 2 && data.frames.find((frame) =>
      data.nodes.some((n) => n.canvasFrameId === frame.id && n.nodeKind === "task" && n.status === "open"),
    )
    const target = first && narrow
      ? data.nodes.find((n) => n.canvasFrameId === first.id && n.nodeKind === "task" && n.status === "open")
      : first
    return {
      maxZoom: defaultZoom,
      padding: fitPadding,
      nodes: target ? [{ id: target.id }] : undefined,
    }
  })

  function imagePosition(index: number) {
    const viewport = flow.getViewport()
    const left = (side.left + 24 - viewport.x) / viewport.zoom
    const top = (wb.headerHeight + 24 - viewport.y) / viewport.zoom
    const availableWidth = (width - side.left - side.right - 48) / viewport.zoom
    const availableHeight = (height - wb.headerHeight - 160) / viewport.zoom
    const columns = Math.max(1, Math.floor(availableWidth / (imageSize.width + 20)))
    const rows = Math.max(1, Math.floor(availableHeight / (imageSize.height + 20)))
    // Fill free spots in the visible area, then stagger additional images.
    const occupied = flow.getNodes().filter((item) => item.type !== "frame")
    const slots = Array.from({ length: columns * rows }, (_, i) => ({
      x: left + (i % columns) * (imageSize.width + 20),
      y: top + Math.floor(i / columns) * (imageSize.height + 20),
    }))
    const free = slots.filter(({ x, y }) => !occupied.some((item) =>
      x < item.position.x + (item.measured?.width ?? CARD.width) &&
      x + imageSize.width > item.position.x &&
      y < item.position.y + (item.measured?.height ?? CARD.height) &&
      y + imageSize.height > item.position.y,
    ))
    if (free[index]) return free[index]
    const offset = (data.images?.length ?? 0) + index
    const slot = slots[offset % slots.length]
    const shift = 20 * (1 + Math.floor(offset / slots.length) % 4)
    return { x: slot.x + shift, y: slot.y + shift }
  }
  const upload = useCanvasImageInput(space, imagePosition)
  useCanvasPaste(wb.view === "canvas" && wb.historyScope === space &&
    !wb.inspect && !wb.scratchpad.open && !painting && !dragging && !connecting, upload.add)

  const center = () => {
    const r = surface.current!.getBoundingClientRect()
    const point = flow.screenToFlowPosition({
      x: r.x + r.width * 0.4,
      y: r.y + r.height * 0.4,
    })
    // Use the whole tile, including its actions. Reserve a full row for the new, unmeasured card.
    const column = flow.getNodes()
      .filter((item) => item.type !== "frame" && Math.abs(item.position.x - point.x) < CARD.width)
      .sort((a, b) => a.position.y - b.position.y)
    for (const item of column) {
      if (point.y + CARD_ROW_HEIGHT <= item.position.y) break
      const step = item.measured?.height ? item.measured.height + 24 : CARD_ROW_HEIGHT
      point.y = Math.max(point.y, item.position.y + step)
    }
    return point
  }

  const create = (kind: NodeKind | "frame", position = center()) =>
    act(async () => {
      if (kind === "requirement") {
        setRequirement({ position })
        return
      }
      const isFrame = kind === "frame",
        v = await ask({
          title: isFrame ? "新建矩形框" : "新建" + kindNames[kind],
          fields: [{ key: "title", label: "标题" }],
          submit: "创建",
        })
      if (!v) return
      if (isFrame)
        await write("/frames", "POST", {
          title: v.title,
          projectId: pid,
          ...position,
          width: 520,
          height: 340,
        })
      else {
        const n = await write<WorkNode>("/nodes", "POST", {
          title: v.title,
          nodeKind: kind,
          projectId: pid,
          ...position,
        })
        wb.nodesCreated([n])
        wb.openInspector(n)
      }
    })

  const evolve = (op: EvolutionOp, targets: WorkNode[]) =>
    act(async () => {
      const ids = targets.map((n) => n.id)
      if (op === "freeze" || op === "unfreeze") {
        await write("/evolution/" + op, "POST", { nodeIds: ids })
        return
      }
      if (op === "merge") {
        setRequirement({ sources: targets })
        return
      }
      const v = await ask({
        title: op === "split" ? "拆分为提案" : "快捷创建 Task",
        fields:
          op === "split"
            ? [
                {
                  key: "titles",
                  label: "每行一个子提案（至少两项）",
                  long: true,
                },
              ]
            : [
                {
                  key: "title",
                  label: "标题",
                  value: op === "quick-task" ? targets[0].title : "",
                },
              ],
      })
      if (!v) return
      if (op === "split") {
        const result = await write<{ children: WorkNode[] }>("/evolution/split", "POST", {
          sourceId: ids[0],
          children: v.titles
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean)
            .map((title) => ({ title })),
        })
        wb.nodesCreated(result.children)
      } else {
        const node = await write<WorkNode>(
          "/evolution/" + op, "POST",
          { title: v.title, sourceId: ids[0] },
        )
        wb.nodesCreated([node])
        wb.openInspector(node)
      }
    })

  const archive = () =>
    act(async () => {
      if (selectedImages.length) {
        await removeSelection([], [], [])
        return
      }
      const f = onlyFrame
      const n = selected.length === 1 && !selectedFrames.length ? selected[0] : null
      if (f) {
        if (!(await ask({
          title: "删除矩形框？",
          description: "框内节点将保留在原位置。",
          confirm: true,
          submit: "删除",
        }))) return
        invalidateUndo()
        await write("/frames/" + f.id, "DELETE", {})
      } else if (n) {
        const node = flow.getInternalNode(n.id)
        const token = epoch.current
        const center = surface.current?.dataset.fxEnabled === "true" && node?.measured.width && node.measured.height ? {
          x: node.internals.positionAbsolute.x + node.measured.width / 2,
          y: node.internals.positionAbsolute.y + node.measured.height / 2,
        } : null
        if (!(await archiveNode(n.id, invalidateUndo))) return
        if (center && surface.current && token === epoch.current)
          burst("steam", flow.flowToScreenPosition(center), token)
      }
    })

  async function removeSelection(nodeIds: string[], edgeIds: string[], frameIds: string[]) {
    if (busy.current) return
    const imageIds = selectedImages.map((image) => image.id)
    if (imageIds.length) {
      const mixed = nodeIds.length || edgeIds.length || frameIds.length
      if (!await ask({
        title: mixed ? "删除所选内容？" : "从画布移除图片？",
        description: (mixed ? "所选卡片、连线和矩形框也将一并移除。" : "") +
          `将移除 ${imageIds.length} 张图片。已引用这些图片的需求仍可预览和派发。`,
        confirm: true,
        submit: mixed ? "确认删除" : "确认移除",
      })) return
    }
    cancelFocus()
    invalidateUndo()
    busy.current = true
    try {
      await gestures.flush()
      for (const id of nodeIds) cancelNodeUploads(id)
      await write("/canvas/delete", "POST", {
        space, nodeIds, edgeIds, frameIds, imageIds: imageIds.length ? imageIds : undefined,
      }, space)
      setEdgeSelection(new Set())
    } finally {
      busy.current = false
    }
  }

  useCanvasDelete(surface, () => {
    if (wb.view !== "canvas" || wb.historyScope !== space || wb.inspect || wb.scratchpad.open || busy.current)
      return false
    const nodeIds = selected.map((n) => n.id)
    const edgeIds = data.edges.filter((e) => edgeSelection.has(e.id)).map((e) => e.id)
    const frameIds = selectedFrames.map((f) => f.id)
    if (!nodeIds.length && !edgeIds.length && !frameIds.length && !selectedImages.length) return false
    void act(() => trackWrite(space, removeSelection(nodeIds, edgeIds, frameIds)))
    return true
  })

  const kitchen = (n: WorkNode) => {
    const req = data.edges.find(
      (e) =>
        e.relation === "derive" &&
        e.targetNodeId === n.id &&
        data.nodes.some(
          (k) => k.id === e.sourceNodeId && k.nodeKind === "requirement",
        ),
    )
    wb.openInKitchen({
      taskId: n.id,
      requirementId: req?.sourceNodeId ?? null,
      projectId: n.projectId,
    })
  }
  const actions: CanvasActions = {
    editingId: inspector?.id,
    edit: (n, trigger) => {
      cancelFocus()
      selectOnly([n.id])
      wb.openInspector(n, trigger)
    },
    kitchen,
    plopping,
    finishPlop: (id) => setPlopping((old) => {
      const next = new Set(old)
      next.delete(id)
      return next
    }),
  }

  function arrange() {
    return trackWrite(space, arrangeAndFit())
  }

  async function arrangeAndFit() {
    if (busy.current) return
    busy.current = true
    invalidateUndo()
    let ticket = generation.current
    try {
      // flush() can start a queued nudge and invalidate the previous undo synchronously.
      const flushing = gestures.flush()
      ticket = generation.current
      await flushing
      if (ticket !== generation.current) return
      const before = client.getQueryData<Canvas>([canvasPath(space)])!
      const heights = new Map(flow.getNodes().map((n) => [n.id, n.measured?.height ?? 0]))
      const next = arrangeCanvas(before, heights)
      const nodes = new Map(next.nodes.map((n) => [n.id, n]))
      const frames = new Map(next.frames.map((f) => [f.id, f]))
      const changed = before.nodes.some((n) => {
        const target = nodes.get(n.id)!
        return n.x !== target.x || n.y !== target.y || n.canvasFrameId !== target.frameId
      }) || before.frames.some((f) => {
        const target = frames.get(f.id)!
        return f.x !== target.x || f.y !== target.y || f.width !== target.width || f.height !== target.height
      })
      if (!changed) return
      if (!reduced) surface.current?.classList.add("arranging")
      setItems((old) => old.map((item) => {
        if (item.type === "tile") {
          const target = nodes.get(item.id)
          return target ? { ...item, position: { x: target.x, y: target.y } } : item
        }
        if (item.type === "image") return item
        const target = frames.get(item.id)
        if (!target) return item
        const position = { x: target.x, y: target.y }
        const size = { width: target.width, height: target.height }
        return {
          ...item,
          position,
          ...size,
          measured: size,
          style: { ...item.style, ...size },
          data: { ...item.data, frame: { ...item.data.frame, ...position, ...size } },
        }
      }))
      const motion = reduced ? Promise.resolve() : new Promise<void>((resolve) => setTimeout(resolve, 200))
      const [saved] = await Promise.all([commitLayout(next, ticket), motion])
      if (ticket !== generation.current) return
      surface.current?.classList.remove("arranging")
      void flow.fitView({ padding: fitPadding, maxZoom: 1.1, duration: 0 })
      const id = arrangeId.current
      if (!id || id !== historyState(space)?.undo?.id || wb.historyScope !== space) {
        toast.success("已整理画布")
        return
      }
      undoRevisions.current = new Map([...saved.nodes, ...saved.frames].map((item) => [item.id, item.layoutRevision]))
      undoToast.current = toast.success("已整理画布", { action: {
        label: "撤销",
        onClick: () => {
          if (ticket !== generation.current) return
          invalidateUndo()
          wb.runHistory("undo", id)
        },
      } })
    } catch (error) {
      if (generation.current === ticket) toast.error(error instanceof Error ? error.message : "整理失败")
    } finally {
      surface.current?.classList.remove("arranging")
      busy.current = false
    }
  }

  const edges = useMemo(
    () =>
      data.edges.map(
        (e): FlowEdge => ({
          id: e.id,
          source: e.sourceNodeId,
          target: e.targetNodeId,
          sourceHandle: e.sourceSide,
          targetHandle: e.targetSide,
          type: "kitchen",
          selected: edgeSelection.has(e.id),
          data: { flowing: edgeFlows(e, edgeSelection.has(e.id), executing) },
          ...edgeStyle(e),
        }),
      ),
    [data.edges, edgeSelection, executing],
  )
  const hasSelection = selected.length > 0 || selectedFrames.length > 0 || selectedImages.length > 0
  const bar = reveal(reduced, { y: 8 })

  const canvas = (
    <CanvasActionsContext.Provider value={actions}>
      <section
        ref={surface}
        data-fx-enabled={fxEnabled}
        data-dragging={dragging || paneGesture || connecting || items.some((item) => item.dragging || item.resizing)}
        onPointerCancel={() => { marquee.current = false }}
        aria-label="菜品设计台画布"
        className="relative size-full"
        onKeyDownCapture={(event) => {
          const target = event.target
          if (target instanceof Element && target.matches(".react-flow__node, .react-flow__edge") &&
              ["Enter", " ", "Escape"].includes(event.key)) cancelFocus()
        }}
        onDoubleClick={(e) => {
          if (
            e.target instanceof Element &&
            e.target.classList.contains("react-flow__pane")
          )
            void create(
              "idea",
              flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }),
            )
        }}
      >
        <ReactFlow<Item>
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onEdgesChange={(changes) => {
            if (changes.some((change) => change.type === "select")) cancelFocus()
            setEdgeSelection((old) => {
              const next = new Set(old)
              for (const change of changes) {
                if (change.type === "select" && change.selected) next.add(change.id)
                else if (change.type === "select" || change.type === "remove") next.delete(change.id)
              }
              return next
            })
          }}
          nodes={items}
          edges={edges}
          onNodesChange={(changes) => {
            // Partial selection also hits the background frame behind each card.
            // Only explicit selections (handle, keyboard or layer list) target frames.
            gestures.onNodesChange(marquee.current ? changes.filter((change) =>
              change.type !== "select" || !change.selected || flow.getNode(change.id)?.type !== "frame",
            ) : changes)
          }}
          onEdgeClick={cancelFocus}
          onSelectionStart={() => { marquee.current = true; cancelFocus() }}
          onSelectionEnd={() => { marquee.current = false }}
          onPaneClick={() => {
            cancelFocus()
            if (painting) {
              exitBrush()
              return
            }
            if (inspector) wb.closeInspector(inspector.id)
          }}
          onNodeClick={(_, item) => {
            cancelFocus()
            if (painting) return
            if (inspector && item.type === "tile" && item.id !== inspector.id) wb.openInspector(item.data.n)
          }}
          onNodeDoubleClick={(event, item) => {
            if (painting) return
            if (item.type === "image") setPreviewImage(item.data.image)
            else if (item.type === "tile") wb.openInspector(item.data.n)
            else if (event.target instanceof Element && event.target.closest(".frame-handle")) {
              selectOnly([item.id])
              setTitleRequest((previous) => ({ id: item.id, seq: (previous?.seq ?? 0) + 1 }))
            }
          }}
          onNodeDragStart={() => { setDragging(true); gestures.onNodeDragStart() }}
          onNodeDrag={gestures.onNodeDrag}
          onNodeDragStop={(...args) => { setDragging(false); gestures.onNodeDragStop(...args) }}
          connectionMode={ConnectionMode.Loose}
          isValidConnection={({ source, target }) => source !== target && !data.edges.some((e) =>
            e.relation === "reference" && e.sourceNodeId === source && e.targetNodeId === target)}
          onConnect={(v) => void act(async () => {
            const token = epoch.current
            await write("/edges", "POST", {
              sourceNodeId: v.source, targetNodeId: v.target,
              sourceSide: v.sourceHandle, targetSide: v.targetHandle,
            })
            const handle = surface.current?.querySelector(
              `.react-flow__node[data-id="${CSS.escape(v.target)}"] .react-flow__handle[data-handleid="${v.targetHandle}"]`,
            )
            const rect = handle?.getBoundingClientRect()
            if (rect) burst("seasoning", { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }, token)
          })}
          onEdgeDoubleClick={(_, edge) =>
            void act(async () => {
              if (data.edges.find((item) => item.id === edge.id)?.relation !== "reference") {
                toast.info("选中演进线后，按 Delete 或 Backspace 解除关系，两端卡片都会保留。")
                return
              }
              if (
                await ask({
                  title: "移除引用线？",
                  description: "两端卡片都会保留。",
                  confirm: true,
                })
              )
                await write("/edges/" + edge.id, "DELETE", {})
            })
          }
          defaultViewport={initialViewport ?? { x: 24, y: wb.headerHeight, zoom: defaultZoom }}
          fitView={fitOnOpen}
          fitViewOptions={initialFitOptions}
          onMoveStart={() => setMoving(true)}
          onMoveEnd={(_, v) => {
            setMoving(false)
            rememberViewport(v)
          }}
          panOnScroll
          zoomOnPinch
          zoomActivationKeyCode={["Meta", "Control"]}
          zoomOnDoubleClick={false}
          panOnDrag={hand ? [0, 1, 2] : [1, 2]}
          selectionOnDrag={!hand && !painting}
          nodesDraggable={!painting}
          nodesConnectable={!painting}
          elementsSelectable={!painting}
          selectionMode={SelectionMode.Partial}
          panActivationKeyCode="Space"
          multiSelectionKeyCode={["Meta", "Control", "Shift"]}
          deleteKeyCode={null}
          elevateNodesOnSelect={false}
          minZoom={0.15}
          maxZoom={2}
          proOptions={{ hideAttribution: true }}
        >
          {inspector && !narrow && wb.view === "canvas" && wb.inspect?.id === inspector.id && (
            <CanvasInspector key={inspector.id} target={inspector} selection={hasSelection}
              paneWidth={width} insets={coveredInsets(wb, narrow, width, false)} onCrowded={onCrowded} />
          )}
          {!selectedImages.length && canMerge(selected) && (
            <MergePreview sources={tiles.filter((item) => item.selected)} nodes={tiles} />
          )}
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} />
          {wb.miniMap && (
            <MiniMap
              pannable
              zoomable
              position="bottom-right"
              ariaLabel="小地图"
              nodeColor={(n) =>
                n.type === "frame" ? "var(--muted)" : "var(--brand)"
              }
              nodeBorderRadius={4}
              style={{ right: "calc(var(--inset-r) - 15px)", bottom: 4 }}
              className="overflow-hidden rounded-lg border border-border"
            />
          )}
        </ReactFlow>
        <Button type="button" size="sm" variant="outline" className="absolute top-(--header-h) right-3 z-10 md:hidden" onClick={() => void arrange()}>
          <LayoutGrid />一键整理
        </Button>
        <CanvasEffects bursts={bursts} finish={(id) => setBursts((old) => old.filter((b) => b.id !== id))} />
        {upload.field}
        {upload.status && (
          <div className="pointer-events-none absolute top-(--header-h) right-(--inset-r) bottom-36 z-10 flex max-w-[min(24rem,85vw)] flex-col">
            <Frame spacing="sm" className="pointer-events-auto min-h-0 bg-float">
              <FramePanel className="min-h-0 overflow-auto">{upload.status}</FramePanel>
            </Frame>
          </div>
        )}
        {previewImage && <ImagePreview image={previewImage} label="画布图片" close={() => setPreviewImage(null)} />}
        {requirement && <RequirementDialog action={requirement} space={space} close={() => setRequirement(null)} />}
        {!data.nodes.length && !data.frames.length && !data.images?.length && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <div className="pointer-events-auto">
              <Blank
                media={<RecipeRemy />}
                title="菜品设计台还是空的"
                description="从一个议题开始，或双击空白处记下想法。"
                action="新建议题"
                actionClassName="remy-key-btn"
                onClick={() => create("idea")}
              />
            </div>
          </div>
        )}
        <div className="canvas-tools @container/tools pointer-events-none absolute right-(--inset-r) bottom-4 left-(--inset-l) z-10 flex flex-col items-center gap-2 max-md:bottom-18">
          <div className="max-md:hidden @min-[30rem]/tools:absolute @min-[30rem]/tools:bottom-0 @min-[30rem]/tools:left-0 @max-[30rem]/tools:*:flex-row">
            <CanvasControls arrange={() => void arrange()} fit={fitCanvas} />
          </div>
          <AnimatePresence>
            {hasSelection && (
              <motion.div key="selection" className="min-w-0 max-w-full md:@min-[30rem]/tools:max-w-[calc(100%-6rem)]" {...bar}>
                <SelectionBar
                  nodes={selected}
                  frames={selectedFrames}
                  images={selectedImages}
                  previewImage={setPreviewImage}
                  space={space}
                  members={onlyFrame ? data.nodes.filter((n) => n.canvasFrameId === onlyFrame.id) : []}
                  focusTitle={titleRequest && titleRequest.id === onlyFrame?.id ? titleRequest.seq : 0}
                  titleFocused={() => setTitleRequest(null)}
                  edit={actions.edit}
                  focus={(id) =>
                    void flow.fitView({ nodes: [{ id }], padding: fitPadding, maxZoom: 1.2 })
                  }
                  duplicate={(n) =>
                    void act(async () => {
                      wb.nodesCreated([await write<WorkNode>("/nodes/" + n.id + "/duplicate", "POST", {})])
                      if (n.images?.some((image) => image.archivedAt))
                        toast.warning("已跳过从画布移除的图片，请核对副本中的图号。")
                    })
                  }
                  kitchen={kitchen}
                  evolve={evolve}
                  archive={archive}
                />
              </motion.div>
            )}
          </AnimatePresence>
          <CreationBar
            hand={hand}
            setHand={setHand}
            create={(k) => void create(k)}
            addImages={upload.open}
            scratchpad={() => wb.toggleScratchpad(true)}
          />
        </div>
      </section>
    </CanvasActionsContext.Provider>
  )
  return <CanvasImagePlacement value={imagePosition}>{canvas}</CanvasImagePlacement>
}
