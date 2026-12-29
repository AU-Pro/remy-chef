import { TaskLogHost } from "@/features/inspector/task-log"
import { TaskLaunchHost } from "@/features/inspector/task-launch"
import { useCanvas } from "@/lib/use-canvas"
import {
  Suspense,
  lazy,
  memo,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react"
import { AnimatePresence, motion, useIsPresent } from "motion/react"
import type { Project } from "@remy/shared"
import { useResource } from "@/lib/api"
import { Failure, Loading } from "@/components/common"
import { KitchenScene, TableScene } from "@/features/header/header-scenes"
import { PipelineHeader } from "@/features/header/pipeline-header"
import { FloatingDock } from "@/features/dock/floating-dock"
import { useDraftSync } from "@/features/scratchpad/use-scratchpad"
import { PreferencesDialog } from "@/features/settings/preferences-dialog"
import { ProjectDialog } from "@/features/dock/project-dialog"
import { workViewMotion } from "./motion"
import "./task-transfer.css"
import { useHotkeys } from "./use-hotkeys"
import { CardPaintBar } from "./card-paint-bar"
import { exitBrush, getPaintState } from "./use-card-paint"
import {
  InlineDetailRail,
  PANEL,
  WorkbenchContext,
  WorkbenchProvider,
  type Workbench as WorkbenchState,
  coveredInsets,
  useMediaQuery,
  useNarrow,
  type View,
  useWorkbench,
} from "./workbench-state"

const MenuDesignCanvas = lazy(() =>
  import("@/features/canvas/menu-design-canvas").then((m) => ({
    default: m.MenuDesignCanvas,
  })),
)
const KitchenBoard = lazy(() =>
  import("@/features/board/kitchen-board").then((m) => ({
    default: m.KitchenBoard,
  })),
)
const ScratchpadPanel = lazy(() =>
  import("@/features/scratchpad/scratchpad-panel").then((m) => ({
    default: m.ScratchpadPanel,
  })),
)
const ConvertDialog = lazy(() =>
  import("@/features/scratchpad/convert-dialog").then((m) => ({
    default: m.ConvertDialog,
  })),
)
const Inspector = lazy(() =>
  import("@/features/inspector/inspector-shell").then((m) => ({
    default: m.Inspector,
  })),
)

export function Workbench() {
  const projects = useResource<Project[]>("/projects")
  if (projects.error)
    return (
      <main className="grid h-dvh place-items-center bg-surface p-6">
        <div className="w-full max-w-md">
          <Failure error={projects.error} retry={projects.refetch} />
        </div>
      </main>
    )
  if (!projects.data)
    return (
      <main className="grid h-dvh place-items-center bg-surface">
        <Loading label="正在载入项目" className="w-80" />
      </main>
    )
  return (
    <WorkbenchProvider projects={projects.data}>
      <TaskLogHost>
        <WorkbenchShell />
      </TaskLogHost>
    </WorkbenchProvider>
  )
}

function useInspectorSurface(narrow: boolean) {
  const wb = useWorkbench()
  const [crowdedId, setCrowdedId] = useState<string | null>(null)
  const query = useCanvas(wb.space, { enabled: wb.view === "canvas" })
  const target = wb.inspect
  const crossSpace = target?.projectId !== undefined && (target.projectId ?? "none") !== wb.space
  const drawer = !!target && (narrow || wb.view === "board" || crossSpace)
  const present = query.data?.nodes.some((n) => n.id === target?.id)
  const missing = target && !drawer && query.data && !present
  const { closeInspector } = wb
  useLayoutEffect(() => {
    if (missing && target) closeInspector(target.id)
  }, [missing, target, closeInspector])
  const canvasTarget = target && !drawer && present ? target : null
  return { drawer: drawer || canvasTarget?.id === crowdedId, canvasTarget, setCrowdedId }
}

// Returning from “all projects” also changes the board filter. Keep the
// departing lanes on their original query until the exit has finished.
const BoardSurface = memo(function BoardSurface({ state }: { state: WorkbenchState }) {
  return (
    <WorkbenchContext.Provider value={state}>
      <TaskLaunchHost>
        <KitchenBoard />
      </TaskLaunchHost>
    </WorkbenchContext.Provider>
  )
}, (_, next) => next.state.view !== "board")

function WorkView({ view, children }: { view: View; children: ReactNode }) {
  const wb = useWorkbench()
  const present = useIsPresent()
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)")
  return (
    <motion.div
      data-work-view={view}
      {...wb.historySurface("view")}
      data-launch-surface=""
      inert={!present}
      className="absolute inset-0 isolate"
      {...workViewMotion(view === "board", reduced)}
    >
      {children}
    </motion.div>
  )
}

function WorkbenchShell() {
  const wb = useWorkbench()
  const narrow = useNarrow()
  const { drawer, canvasTarget, setCrowdedId } = useInspectorSurface(narrow)
  // Keep the outgoing surface in place while its lazy sibling loads. Start
  // both sides of the move in the same commit, never against a blank fallback.
  const view = useDeferredValue(wb.view)
  const drafts = useDraftSync()
  const shell = useRef<HTMLElement>(null)
  const [width, setWidth] = useState(() => window.innerWidth)
  useHotkeys({
    runHistory: wb.runHistory,
    toggleScratchpad: () => wb.toggleScratchpad(),
    closeTopmost: wb.closeTopmost,
  })
  useEffect(() => {
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Shift" && getPaintState().brush) exitBrush()
    }
    window.addEventListener("keyup", onKeyUp)
    return () => window.removeEventListener("keyup", onKeyUp)
  }, [])
  const padUsed = useLatch(wb.scratchpad.open)
  const convertUsed = useLatch(!!wb.convertId)
  useLayoutEffect(() => {
    const el = shell.current!
    const sync = () => setWidth(el.clientWidth)
    const obs = new ResizeObserver(sync)
    sync()
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  const padOpen = wb.scratchpad.open && !narrow
  const inspectorOpen = drawer && !narrow
  const covered = coveredInsets(wb, narrow, width, drawer)
  const widths = covered.size
  const insetL = (covered.left === 24 ? 16 : covered.left) + "px"
  const availableWidth = width - covered.left - covered.right
  const crowded = !narrow && availableWidth < 360
  // Reserve the external rail's width beside the board, including its gap from the drawer.
  const railWidth = PANEL.inspector.rail
  const inlineRail = narrow || availableWidth < railWidth
  const boardRail = wb.view === "board" && inspectorOpen && !inlineRail ? railWidth : 0
  const insetR = (covered.right === 24 ? 16 : covered.right + boardRail) + "px"
  const headerLeft = crowded && padOpen ? "12px" : insetL
  const headerRight = crowded && inspectorOpen ? "12px" : insetR

  return (
    <main
      ref={shell}
      className="relative h-dvh overflow-clip bg-surface text-foreground"
      style={{
        "--inset-l": insetL, "--inset-r": insetR,
        "--header-h": wb.headerHeight + "px",
        "--panel-top": crowded ? "var(--header-h)" : "12px",
        "--panel-max-width": widths.cap + "px",
        "--notebook-width": widths.left + "px",
        "--inspector-width": widths.right + "px",
      } as CSSProperties}
    >
      <Suspense
        fallback={
          <div className="grid h-full place-items-center">
            <Loading className="w-80" />
          </div>
        }
      >
        <AnimatePresence initial={false}>
          <WorkView key={view} view={view}>
            {view === "canvas" ? (
              <MenuDesignCanvas key={wb.space} inspector={canvasTarget} drawerOpen={drawer} onCrowded={setCrowdedId} />
            ) : (
              <BoardSurface state={wb} />
            )}
          </WorkView>
        </AnimatePresence>
      </Suspense>
      <div
        style={{ left: headerLeft, right: headerRight }}
        className="header-position absolute top-3 z-10"
      >
        <PipelineHeader sceneSlot={wb.view === "board" ? <KitchenScene /> : <TableScene />} />
      </div>
      {wb.view !== "board" && <CardPaintBar />}
      <FloatingDock drawerOpen={drawer} />
      <Suspense
        fallback={
          drawer ? (
            <aside className="inspector absolute top-(--panel-top) right-3 bottom-3 z-20 w-(--inspector-width)">
              <Loading />
            </aside>
          ) : null
        }
      >
        <InlineDetailRail value={inlineRail}>
          <AnimatePresence>
            {drawer && wb.inspect && (
              <Inspector
                key={wb.inspect.id}
                id={wb.inspect.id}
                task={wb.inspect.nodeKind === "task"}
                maxWidth={narrow ? undefined : widths.cap}
                open={wb.openInspector}
                close={() => wb.closeInspector(wb.inspect!.id)}
                brand={
                  !narrow && wb.dock.side === "right" && drawer
                    ? () => wb.closeInspector(wb.inspect!.id)
                    : undefined
                }
              />
            )}
          </AnimatePresence>
        </InlineDetailRail>
      </Suspense>
      <Suspense fallback={null}>
        {padUsed && <ScratchpadPanel drawerOpen={drawer} loaded={!!drafts.data} error={drafts.error} retry={drafts.refetch} />}
      </Suspense>
      <Suspense fallback={null}>
        {convertUsed && <ConvertDialog />}
      </Suspense>
      <PreferencesDialog />
      {wb.projectDialog && <ProjectDialog project={wb.projectDialog.project} onClosed={wb.closeProjectDialog} />}
    </main>
  )
}

/** True from the first time `on` is true, so a lazily loaded overlay stays mounted for its exit animation. */
function useLatch(on: boolean) {
  const [latched, setLatched] = useState(on)
  if (on && !latched) setLatched(true)
  return latched || on
}
