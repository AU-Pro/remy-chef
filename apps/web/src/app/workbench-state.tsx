import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react"
import type { Project, WorkNode } from "@remy/shared"
import { useTheme } from "@/components/theme"

export type View = "canvas" | "board"
export type Track = "global" | "project"
export type NodeLink = Pick<WorkNode, "id" | "nodeKind">
export type Locatable = { id: string; projectId: string | null }
export type CanvasFocus = {
  ids?: string[]
  kind?: "topic" | "requirement"
  seq: number
}
export type Highlight = { id: string; seq: number }
type Panel = "inspector" | "scratchpad" | "mini"

export function boardPath(track: Track, filter: string, requirementId?: string) {
  return (
    "/board?" +
    new URLSearchParams({
      track,
      filter,
      ...(requirementId ? { requirementId } : {}),
    })
  )
}

function useWorkbenchValue(projects: Project[]) {
  const [headerHeight, setHeaderHeight] = useState(80)
  const { settings } = useTheme()
  const [choice, choose] = useState(
    () => localStorage.getItem("remy.space") ?? projects[0]?.id ?? "none",
  )
  const project = projects.find((p) => p.id === choice)
  const space = project?.id ?? "none"
  const [view, setViewState] = useState<View>(() =>
    location.pathname === "/board" ? "board" : "canvas",
  )
  const [boardFilter, setBoardFilter] = useState("all")
  const [selectedTrack, setBoardTrack] = useState<Track>("global")
  const [boardFocus, setBoardFocus] = useState<string | null>(null)
  const [inspect, setInspect] = useState<NodeLink | null>(null)
  const [mini, setMini] = useState<string | null>(null)
  const [focus, setFocus] = useState<CanvasFocus | null>(null)
  const [highlight, setHighlight] = useState<Highlight | null>(null)
  const [scratchpad, setScratchpad] = useState({
    open: false,
    activeId: null as string | null,
  })
  const [prefsOpen, setPrefsOpen] = useState(false)
  const [miniMap, setMiniMap] = useState(false)
  const [convertId, setConvertId] = useState<string | null>(null)
  const order = useRef<Panel[]>([])
  const seq = useRef(0)
  const next = () => ++seq.current

  const boardProject = projects.find((p) => p.id === boardFilter)
  const boardTrack: Track = boardProject ? selectedTrack : "global"

  const raise = (panel: Panel) => {
    order.current = [panel, ...order.current.filter((p) => p !== panel)]
  }
  const drop = (panel: Panel) => {
    order.current = order.current.filter((p) => p !== panel)
  }

  useEffect(() => {
    if (!highlight) return
    const timer = setTimeout(() => setHighlight(null), 1600)
    return () => clearTimeout(timer)
  }, [highlight])

  const setView = useCallback((v: View) => {
    setViewState(v)
    setMini(null)
    drop("mini")
    history.replaceState(null, "", "/" + v)
  }, [])

  const switchSpace = (id: string) => {
    choose(id)
    setBoardFilter(id)
    setBoardFocus(null)
    localStorage.setItem("remy.space", id)
    if (id !== space) {
      setInspect(null)
      setMini(null)
      setFocus(null)
      drop("inspector")
      drop("mini")
    }
  }

  const openInspector = (n: NodeLink | null) => {
    setInspect(n ? { id: n.id, nodeKind: n.nodeKind } : null)
    if (n) raise("inspector")
    else drop("inspector")
  }

  const focusCanvas = (target: Omit<CanvasFocus, "seq">) => {
    setView("canvas")
    setFocus({ ...target, seq: next() })
  }

  const locateOnCanvas = (n: Locatable) => {
    switchSpace(n.projectId ?? "none")
    setInspect(null)
    drop("inspector")
    focusCanvas({ ids: [n.id] })
    setHighlight({ id: n.id, seq: next() })
  }

  const openInKitchen = (target: {
    taskId?: string
    requirementId?: string | null
    projectId: string | null
  }) => {
    const pid = target.projectId ?? "none"
    if (boardFilter !== "all" && boardFilter !== pid) setBoardFilter(pid)
    setBoardFocus(target.requirementId ?? null)
    setView("board")
    if (target.taskId) setHighlight({ id: target.taskId, seq: next() })
  }

  const openMini = (id: string) => {
    setInspect(null)
    drop("inspector")
    setView("canvas")
    setMini(id)
    raise("mini")
  }
  const closeMini = () => {
    setMini(null)
    drop("mini")
  }

  const toggleScratchpad = (open?: boolean) =>
    setScratchpad((s) => {
      const v = open ?? !s.open
      if (v) raise("scratchpad")
      else drop("scratchpad")
      return { ...s, open: v }
    })
  const setActiveDraft = (activeId: string | null) =>
    setScratchpad((s) => ({ ...s, activeId }))

  const closeTopmost = () => {
    const top = order.current[0]
    if (top === "inspector") openInspector(null)
    else if (top === "mini") closeMini()
    else if (top === "scratchpad") toggleScratchpad(false)
    return !!top
  }

  const resetAfterSeed = (fresh: Project[]) => {
    if (
      !["none", "all"].includes(boardFilter) &&
      !fresh.some((p) => p.id === boardFilter)
    )
      setBoardFilter("all")
    if (space !== "none" && !fresh.some((p) => p.id === space))
      switchSpace("none")
    setBoardFocus(null)
    openInspector(null)
    closeMini()
  }

  const dockHidden =
    (settings.navDock === "right" && !!inspect) ||
    (settings.navDock === "left" && scratchpad.open)

  return {
    headerHeight,
    setHeaderHeight,
    projects,
    project,
    space,
    view,
    setView,
    switchSpace,
    boardFilter,
    setBoardFilter: (id: string) => {
      setBoardFilter(id)
      setBoardFocus(null)
    },
    boardProject,
    boardTrack,
    setBoardTrack,
    boardFocus,
    setBoardFocus,
    inspect,
    openInspector,
    mini,
    openMini,
    closeMini,
    focus,
    focusCanvas,
    locateOnCanvas,
    openInKitchen,
    highlight,
    scratchpad,
    toggleScratchpad,
    setActiveDraft,
    prefsOpen,
    setPrefsOpen,
    miniMap,
    setMiniMap,
    convertId,
    setConvertId,
    closeTopmost,
    resetAfterSeed,
    dock: {
      side: settings.navDock,
      collapsed: settings.navCollapsed,
      hidden: dockHidden,
    },
  }
}

export type Workbench = ReturnType<typeof useWorkbenchValue>

export const PANEL = {
  left: () => Math.min(Math.max(420, innerWidth * 0.38), 640),
  right: () => Math.min(440, innerWidth - 24),
  dock: { expanded: 272, rail: 64 },
  gap: 12,
} as const

/** Horizontal space covered by floating panels, for fitting canvas content into the visible area. */
export function coveredInsets(wb: Workbench, narrow: boolean) {
  const g = PANEL.gap * 2
  if (narrow) return { left: g, right: g }
  const dock = wb.dock.hidden
    ? 0
    : wb.dock.collapsed
      ? PANEL.dock.rail
      : PANEL.dock.expanded
  return {
    left: wb.scratchpad.open
      ? PANEL.left() + g
      : wb.dock.side === "left" && dock
        ? dock + g
        : g,
    right: wb.inspect
      ? PANEL.right() + g
      : wb.dock.side === "right" && dock
        ? dock + g
        : g,
  }
}
const WorkbenchContext = createContext<Workbench | null>(null)

export function WorkbenchProvider({
  projects,
  children,
}: {
  projects: Project[]
  children: ReactNode
}) {
  const value = useWorkbenchValue(projects)
  return (
    <WorkbenchContext.Provider value={value}>
      {children}
    </WorkbenchContext.Provider>
  )
}

export function useWorkbench() {
  const value = useContext(WorkbenchContext)
  if (!value) throw Error("useWorkbench 需要在 WorkbenchProvider 内使用")
  return value
}

/** Same as useWorkbench, but null outside the shell (isolated renders in tests). */
export function useOptionalWorkbench() {
  return useContext(WorkbenchContext)
}

export function useMediaQuery(query: string) {
  const [match, setMatch] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const m = matchMedia(query)
    const cb = () => setMatch(m.matches)
    cb()
    m.addEventListener("change", cb)
    return () => m.removeEventListener("change", cb)
  }, [query])
  return match
}

export const useNarrow = () => useMediaQuery("(max-width: 767px)")
