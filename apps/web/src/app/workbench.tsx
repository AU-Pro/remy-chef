import {
  Suspense,
  lazy,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react"
import { AnimatePresence, motion } from "motion/react"
import type { Project } from "@remy/shared"
import { useResource } from "@/lib/api"
import { Failure, Loading } from "@/components/common"
import { PipelineHeader } from "@/features/header/pipeline-header"
import { FloatingDock } from "@/features/dock/floating-dock"
import { RequirementExecutionWindow } from "@/features/execution-window/requirement-execution-window"
import { useDraftSync } from "@/features/scratchpad/use-scratchpad"
import { PreferencesDialog } from "@/features/settings/preferences-dialog"
import { VIEW_IN, VIEW_OUT } from "./motion"
import { useHotkeys } from "./use-hotkeys"
import {
  PANEL,
  WorkbenchProvider,
  coveredInsets,
  useNarrow,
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

const GAP = PANEL.gap
const PANEL_LEFT = "clamp(420px, 38vw, 640px)"
const PANEL_RIGHT = "min(440px, 100vw - 24px)"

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
      <WorkbenchShell />
    </WorkbenchProvider>
  )
}

function WorkbenchShell() {
  const wb = useWorkbench()
  const narrow = useNarrow()
  const drafts = useDraftSync()
  const shell = useRef<HTMLElement>(null)
  const [width, setWidth] = useState(() => window.innerWidth)
  useHotkeys({
    toggleScratchpad: () => wb.toggleScratchpad(),
    closeTopmost: wb.closeTopmost,
  })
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

  const dock = narrow || wb.dock.hidden
    ? 0
    : wb.dock.collapsed
      ? PANEL.dock.rail
      : PANEL.dock.expanded
  const padOpen = wb.scratchpad.open && !narrow
  const inspectorOpen = !!wb.inspect && !narrow
  const insetL = padOpen
    ? `calc(${PANEL_LEFT} + ${GAP * 2}px)`
    : wb.dock.side === "left" && dock
      ? dock + GAP * 2 + "px"
      : GAP + 4 + "px"
  const insetR = inspectorOpen
    ? `calc(${PANEL_RIGHT} + ${GAP * 2}px)`
    : wb.dock.side === "right" && dock
      ? dock + GAP * 2 + "px"
      : GAP + 4 + "px"
  const covered = coveredInsets(wb, narrow)
  const crowded = !narrow && width - covered.left - covered.right < 360
  const headerLeft = crowded && padOpen ? "12px" : insetL
  const headerRight = crowded && inspectorOpen ? "12px" : insetR

  return (
    <main
      ref={shell}
      className="relative h-dvh overflow-hidden bg-surface text-foreground"
      style={{
        "--inset-l": insetL, "--inset-r": insetR,
        "--header-h": wb.headerHeight + "px",
        "--panel-top": crowded ? "var(--header-h)" : "12px",
        "--panel-max-width": padOpen && inspectorOpen ? "calc((100vw - 36px) / 2)" : "calc(100vw - 24px)",
      } as CSSProperties}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={wb.view}
          className="absolute inset-0"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: VIEW_IN }}
          exit={{ opacity: 0, transition: VIEW_OUT }}
        >
          <Suspense
            fallback={
              <div className="grid h-full place-items-center">
                <Loading className="w-80" />
              </div>
            }
          >
            {wb.view === "canvas" ? (
              <MenuDesignCanvas key={wb.space} />
            ) : (
              <KitchenBoard />
            )}
          </Suspense>
        </motion.div>
      </AnimatePresence>
      <div
        style={{ left: headerLeft, right: headerRight }}
        className="header-position absolute top-3 z-10"
      >
        <PipelineHeader />
      </div>
      <FloatingDock />
      <AnimatePresence>
        {wb.mini && wb.view === "canvas" && (
          <RequirementExecutionWindow
            key={wb.mini}
            id={wb.mini}
            insetLeft={covered.left}
            headerHeight={wb.headerHeight}
            close={wb.closeMini}
          />
        )}
      </AnimatePresence>
      <Suspense
        fallback={
          wb.inspect ? (
            <aside className="inspector absolute top-(--panel-top) right-3 bottom-3 z-20 w-[min(440px,calc(100vw-24px))]">
              <Loading />
            </aside>
          ) : null
        }
      >
        <AnimatePresence>
          {wb.inspect && (
            <Inspector
              key={wb.inspect.id}
              id={wb.inspect.id}
              task={wb.inspect.nodeKind === "task"}
              open={wb.openInspector}
              close={() => wb.openInspector(null)}
              locate={wb.locateOnCanvas}
              mini={wb.openMini}
              brand={
                wb.dock.side === "right" && wb.dock.hidden
                  ? () => wb.openInspector(null)
                  : undefined
              }
            />
          )}
        </AnimatePresence>
      </Suspense>
      <Suspense fallback={null}>
        {padUsed && <ScratchpadPanel loaded={!!drafts.data} />}
      </Suspense>
      <Suspense fallback={null}>
        {convertUsed && <ConvertDialog />}
      </Suspense>
      <PreferencesDialog />
    </main>
  )
}

/** True from the first time `on` is true, so a lazily loaded overlay stays mounted for its exit animation. */
function useLatch(on: boolean) {
  const [latched, setLatched] = useState(on)
  if (on && !latched) setLatched(true)
  return latched || on
}
