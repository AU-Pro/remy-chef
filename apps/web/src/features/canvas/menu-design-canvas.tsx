import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  Background,
  BackgroundVariant,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useReactFlow,
  type Edge as FlowEdge,
  type Viewport,
} from "@xyflow/react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import {
  kindNames,
  type Canvas,
  type Edge,
  type Frame as FrameData,
  type LayoutPatch,
  type NodeKind,
  type WorkNode,
} from "@remy/shared"
import { act, useResource, write } from "@/lib/api"
import { Blank, Failure, Loading, usePrompt } from "@/components/common"
import { reveal } from "@/app/motion"
import {
  coveredInsets,
  useNarrow,
  useWorkbench,
  type CanvasFocus,
} from "@/app/workbench-state"
import {
  CARD,
  CanvasActionsContext,
  FlowNodeCard,
  type CanvasActions,
  type TileNode,
} from "./flow-node-card"
import { CanvasFrameNode, type FrameGeometry, type FrameNode } from "./canvas-frame-node"
import { CreationBar } from "./creation-bar"
import { SelectionBar, type EvolutionOp } from "./selection-bar"
import { CanvasControls } from "./canvas-controls"
import { useCanvasGestures } from "./use-canvas-gestures"

type Item = TileNode | FrameNode
const nodeTypes = { tile: FlowNodeCard, frame: CanvasFrameNode }
const DEFAULT_VIEWPORT: Viewport = { x: 24, y: 176, zoom: 0.9 }
const px = (n: number) => `${Math.round(n)}px` as const

export function MenuDesignCanvas() {
  const { space } = useWorkbench()
  const q = useResource<Canvas>("/canvas?space=" + encodeURIComponent(space))
  return q.error ? (
    <div className="grid h-full place-items-center p-6">
      <div className="w-full max-w-md">
        <Failure error={q.error} retry={q.refetch} />
      </div>
    </div>
  ) : !q.data ? (
    <div className="grid h-full place-items-center">
      <Loading label="正在载入菜单设计台" className="w-80" />
    </div>
  ) : (
    <ReactFlowProvider>
      <Surface data={q.data} />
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
function resolveFocus(f: CanvasFocus, data: Canvas) {
  if (f.ids) return f.ids
  return data.nodes
    .filter((n) =>
      f.kind === "topic"
        ? topicKinds.includes(n.nodeKind)
        : n.nodeKind === "requirement",
    )
    .map((n) => n.id)
}

function Surface({ data }: { data: Canvas }) {
  const wb = useWorkbench()
  const narrow = useNarrow()
  const { space } = wb
  const ask = usePrompt()
  const reduced = useReducedMotion()
  const flow = useReactFlow<Item>()
  const [hand, setHand] = useState(false)
  const [items, setItems] = useState<Item[]>([])
  const [selection, setSelection] = useState<string[]>([])
  const surface = useRef<HTMLDivElement>(null)
  const [resetLayout, resetPreview] = useState(0)
  const selected = data.nodes.filter((n) => selection.includes(n.id))
  const selectedFrame = data.frames.find((f) => selection.includes(f.id))
  const pid = space === "none" ? null : space

  const layout = useCallback(
    (v: Omit<LayoutPatch, "space">) =>
      act(async () => {
        try {
          await write("/canvas/layout", "PATCH", { space, ...v })
        } catch (e) {
          resetPreview((k) => k + 1)
          throw e
        }
      }),
    [space],
  )
  const resize = useCallback(
    (f: FrameData, g: FrameGeometry) =>
      void layout({
        frames: [{ id: f.id, ...g, expectedLayoutRevision: f.layoutRevision }],
        nodes: [],
      }),
    [layout],
  )

  useEffect(() => {
    setItems((old) => {
      const kept = new Set(old.filter((i) => i.selected).map((i) => i.id))
      const top = Math.max(0, ...data.frames.map((f) => f.zIndex)) + 1
      return [
        ...data.frames.map(
          (f): FrameNode => ({
            id: f.id,
            type: "frame",
            position: { x: f.x, y: f.y },
            width: f.width,
            height: f.height,
            style: { width: f.width, height: f.height, pointerEvents: "none" },
            zIndex: f.zIndex,
            dragHandle: ".frame-handle",
            data: {
              frame: f,
              members: data.nodes.filter((n) => n.canvasFrameId === f.id)
                .length,
              resize,
            },
            selected: kept.has(f.id),
          }),
        ),
        ...data.nodes.map(
          (n): TileNode => ({
            id: n.id,
            type: "tile",
            position: { x: n.x, y: n.y },
            style: { width: CARD.width },
            zIndex: top,
            data: { n, progress: data.progress[n.id] },
            selected: kept.has(n.id),
          }),
        ),
      ]
    })
  }, [data, resize, resetLayout])

  const focused = useRef<number | null>(null)
  useEffect(() => {
    const f = wb.focus
    if (!f || focused.current === f.seq || !items.length) return
    const ids = resolveFocus(f, data).filter((id) =>
      items.some((i) => i.id === id),
    )
    if (f.ids && !ids.length) return
    focused.current = f.seq
    if (!ids.length) return
    const side = coveredInsets(wb, narrow)
    const top = parseFloat(
      getComputedStyle(surface.current!).getPropertyValue("--header-h"),
    )
    void flow.fitView({
      nodes: ids.map((id) => ({ id })),
      maxZoom: ids.length > 1 ? 1 : 1.1,
      padding: {
        top: px(top || 160),
        bottom: px(96),
        left: px(side.left + 24),
        right: px(side.right + 24),
      },
      duration: reduced ? 0 : 300,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wb.focus, items, data, flow, reduced])

  const initialViewport = useMemo(() => {
    try {
      return JSON.parse(
        localStorage.getItem("remy.viewport." + space) ?? "null",
      ) as Viewport | null
    } catch {
      return null
    }
  }, [space])
  const initialFitInsets = coveredInsets(wb, narrow)

  const center = () => {
    const r = surface.current!.getBoundingClientRect()
    const point = flow.screenToFlowPosition({
      x: r.x + r.width * 0.4,
      y: r.y + r.height * 0.4,
    })
    while (
      data.nodes.some(
        (n) => Math.abs(n.x - point.x) < CARD.width && Math.abs(n.y - point.y) < 130,
      )
    )
      point.y += 150
    return point
  }

  const create = (kind: NodeKind | "frame", position = center()) =>
    act(async () => {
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
        wb.openInspector(n)
      }
    })

  const editFrame = (f: FrameData) =>
    act(async () => {
      const v = await ask({
        title: "编辑矩形框",
        fields: [
          { key: "title", label: "标题", value: f.title },
          {
            key: "styleVariant",
            label: "样式",
            value: f.styleVariant,
            options: [
              ["default", "标准"],
              ["inverse", "反转"],
              ["ghost", "轻量"],
            ],
          },
        ],
      })
      if (v) await write("/frames/" + f.id, "PATCH", v)
    })

  const evolve = (op: EvolutionOp) =>
    act(async () => {
      const ids = selected.map((n) => n.id)
      if (op === "freeze" || op === "unfreeze") {
        await write("/evolution/" + op, "POST", { nodeIds: ids })
        return
      }
      const v = await ask({
        title:
          op === "merge"
            ? "合并为需求"
            : op === "split"
              ? "拆分为提案"
              : "快捷创建 Task",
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
                  value: op === "quick-task" ? selected[0].title : "",
                },
              ],
      })
      if (!v) return
      if (op === "split")
        await write("/evolution/split", "POST", {
          sourceId: ids[0],
          children: v.titles
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean)
            .map((title) => ({ title })),
        })
      else
        wb.openInspector(
          await write<WorkNode>(
            "/evolution/" + op,
            "POST",
            op === "merge"
              ? { title: v.title, sourceIds: ids }
              : { title: v.title, sourceId: ids[0] },
          ),
        )
    })

  const archive = () =>
    act(async () => {
      const f = selectedFrame && !selected.length ? selectedFrame : null,
        n = selected[0]
      if (
        !(await ask({
          title: f ? "删除矩形框？" : "归档此节点？",
          description: f
            ? "框内节点将保留在原位置。"
            : "节点将移出画布与活动看板。",
          confirm: true,
          submit: f ? "删除" : "归档",
        }))
      )
        return
      await write(f ? "/frames/" + f.id : "/nodes/" + n.id, "DELETE", {})
      setSelection([])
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
  const actions = useMemo<CanvasActions>(
    () => ({ mini: wb.openMini, kitchen }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, wb.openMini],
  )

  const gestures = useCanvasGestures<Item>({
    data,
    flow,
    setItems,
    layout,
    onSelect: (changes) =>
      setSelection((old) => {
        const s = new Set(old)
        changes.forEach((c) => (c.selected ? s.add(c.id) : s.delete(c.id)))
        return [...s]
      }),
  })

  const edges = useMemo(
    () =>
      data.edges.map(
        (e): FlowEdge => ({
          id: e.id,
          source: e.sourceNodeId,
          target: e.targetNodeId,
          type: "smoothstep",
          ...edgeStyle(e),
        }),
      ),
    [data.edges],
  )
  const hasSelection = selected.length > 0 || !!selectedFrame
  const bar = reveal(reduced, { y: 8 })

  return (
    <CanvasActionsContext.Provider value={actions}>
      <section
        ref={surface}
        aria-label="菜单设计台画布"
        className="relative size-full"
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
          nodes={items}
          edges={edges}
          onNodesChange={gestures.onNodesChange}
          onNodeDoubleClick={(_, i) =>
            i.type === "tile"
              ? wb.openInspector(i.data.n)
              : void editFrame(i.data.frame)
          }
          onNodeDragStart={gestures.onNodeDragStart}
          onNodeDrag={gestures.onNodeDrag}
          onNodeDragStop={gestures.onNodeDragStop}
          onConnect={(v) =>
            void act(() =>
              write("/edges", "POST", {
                sourceNodeId: v.source,
                targetNodeId: v.target,
              }),
            )
          }
          onEdgeDoubleClick={(_, edge) =>
            void act(async () => {
              if (
                await ask({
                  title: "移除连线？",
                  description: "仅可手动移除引用连线。",
                  confirm: true,
                })
              )
                await write("/edges/" + edge.id, "DELETE", {})
            })
          }
          defaultViewport={initialViewport ?? DEFAULT_VIEWPORT}
          fitView={!initialViewport && !wb.focus}
          fitViewOptions={{
            maxZoom: DEFAULT_VIEWPORT.zoom,
            padding: {
              top: px(150),
              bottom: px(96),
              left: px(initialFitInsets.left + 24),
              right: px(initialFitInsets.right + 24),
            },
          }}
          onMoveEnd={(_, v) =>
            localStorage.setItem("remy.viewport." + space, JSON.stringify(v))
          }
          panOnScroll
          zoomOnPinch
          zoomOnDoubleClick={false}
          panOnDrag={hand ? [0, 1, 2] : [1, 2]}
          selectionOnDrag={!hand}
          selectionMode={SelectionMode.Partial}
          panActivationKeyCode="Space"
          multiSelectionKeyCode={["Meta", "Control", "Shift"]}
          deleteKeyCode={null}
          elevateNodesOnSelect={false}
          minZoom={0.15}
          maxZoom={2}
          proOptions={{ hideAttribution: true }}
        >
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
        {!data.nodes.length && !data.frames.length && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <div className="pointer-events-auto">
              <Blank
                title="菜单设计台还是空的"
                description="从一个议题开始，或双击空白处记下想法。"
                action="新建议题"
                onClick={() => create("idea")}
              />
            </div>
          </div>
        )}
        <div className="pointer-events-none absolute bottom-4 left-(--inset-l) z-10 max-md:hidden">
          <CanvasControls />
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex flex-col items-center gap-2 pr-(--inset-r) pl-(--inset-l) max-md:bottom-18">
          <AnimatePresence>
            {hasSelection && (
              <motion.div key="selection" {...bar}>
                <SelectionBar
                  nodes={selected}
                  frame={selectedFrame}
                  edit={wb.openInspector}
                  focus={(id) =>
                    void flow.fitView({ nodes: [{ id }], maxZoom: 1.2 })
                  }
                  duplicate={(n) =>
                    void act(() =>
                      write("/nodes/" + n.id + "/duplicate", "POST", {}),
                    )
                  }
                  mini={wb.openMini}
                  kitchen={kitchen}
                  evolve={evolve}
                  editFrame={editFrame}
                  archive={archive}
                />
              </motion.div>
            )}
          </AnimatePresence>
          <CreationBar
            hand={hand}
            setHand={setHand}
            create={(k) => void create(k)}
            scratchpad={() => wb.toggleScratchpad(true)}
          />
        </div>
      </section>
    </CanvasActionsContext.Provider>
  )
}
