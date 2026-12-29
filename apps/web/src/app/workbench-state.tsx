import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react"
import type { CryoSuggestion, Project, WorkNode } from "@remy/shared"
import { toast } from "sonner"
import { useTheme } from "@/components/theme"
import { api, ApiFailure, refreshWorkbench } from "@/lib/api"
import {
  currentScope,
  historyState,
  invalidateEntry,
  resetHistory,
  setHistoryScope,
  waitForWrites,
  type HistoryDirection,
} from "@/lib/history"
import { createTaskTransfer } from "./task-transfer"
import { exitBrush, getPaintState, projectMapOf } from "./use-card-paint"

export type View = "canvas" | "board"
export type Track = "global" | "project"
export type NodeLink = Pick<WorkNode, "id" | "nodeKind"> & { projectId?: string | null }
export type Locatable = { id: string; projectId: string | null }
export type CanvasFocus = {
  space: string
  select?: boolean
  mergePreview?: boolean
  ids?: string[]
  kind?: "topic" | "requirement"
  seq: number
}
export type Highlight = { id: string; seq: number }
type Panel = "inspector" | "scratchpad"

export const BOARD_ZOOM_KEY = "remy.board.zoom.v1"
const BOARD_ZOOM_MIN = 60
const BOARD_ZOOM_MAX = 150
const BOARD_ZOOM_DEFAULT = 100

export function readStoredBoardZoom() {
  if (typeof localStorage === "undefined") return BOARD_ZOOM_DEFAULT
  try {
    const raw = localStorage.getItem(BOARD_ZOOM_KEY)
    if (raw == null) return BOARD_ZOOM_DEFAULT
    const value = Number(raw)
    if (!Number.isInteger(value) || value < BOARD_ZOOM_MIN || value > BOARD_ZOOM_MAX || value % 10 !== 0)
      return BOARD_ZOOM_DEFAULT
    return value
  } catch {
    return BOARD_ZOOM_DEFAULT
  }
}

function clampBoardZoom(value: number) {
  const stepped = Math.round(value / 10) * 10
  return Math.min(BOARD_ZOOM_MAX, Math.max(BOARD_ZOOM_MIN, stepped))
}

function writeStoredBoardZoom(value: number) {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(BOARD_ZOOM_KEY, String(value))
  } catch {
    // Ignore quota / private-mode write failures; in-memory zoom still applies.
  }
}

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
  const [linkedProject] = useState(() => new URLSearchParams(location.search).get("project"))
  const [choice, choose] = useState(() => {
    const saved = localStorage.getItem("remy.space")
    const initial = location.pathname === "/board" ? saved ?? linkedProject : linkedProject ?? saved
    return initial ?? projects[0]?.id ?? "none"
  })
  const project = projects.find((p) => p.id === choice)
  const space = project?.id ?? "none"
  const [view, setViewState] = useState<View>(() =>
    location.pathname === "/board" ? "board" : "canvas",
  )
  const [transfer] = useState(createTaskTransfer)
  useEffect(() => transfer.cancel, [transfer])
  const [selectedFilter, setBoardFilter] = useState(linkedProject ?? "all")
  const boardProject = projects.find((p) => p.id === selectedFilter)
  const boardFilter = boardProject?.id ?? (selectedFilter === "none" ? "none" : "all")
  useEffect(() => {
    if (!linkedProject) return
    const id = view === "board" ? boardFilter : space
    const query = projects.some((p) => p.id === id) ? "?project=" + encodeURIComponent(id) : ""
    history.replaceState(null, "", "/" + view + query)
  }, [linkedProject, view, boardFilter, space, projects])
  const [projectDialog, setProjectDialog] = useState<{ project?: Project } | null>(null)
  const [boardLocate, setBoardLocate] = useState<Highlight | null>(null)
  const [boardZoom, setBoardZoomState] = useState(readStoredBoardZoom)
  const setBoardZoom = useCallback((value: number) => {
    const next = clampBoardZoom(value)
    setBoardZoomState(next)
    writeStoredBoardZoom(next)
  }, [])
  const [boardDragging, setBoardDragging] = useState(false)
  const [inspectorWidth, setInspectorWidth] = useState<number>(PANEL.inspector.width)
  const [boardFocus, setBoardFocus] = useState<Locatable | null>(null)
  const [inspect, setInspect] = useState<NodeLink | null>(null)
  const inspectRef = useRef<NodeLink | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const [arrivals, setArrivals] = useState<string[]>([])
  const nodesCreated = (nodes: WorkNode[], destination: string | null = view === "canvas" ? space : null) => {
    const ids = nodes.filter((n) => (n.projectId ?? "none") === destination).map((n) => n.id)
    if (ids.length) setArrivals((old) => [...old, ...ids])
  }
  const consumeArrivals = useCallback((ids: string[]) => {
    setArrivals((old) => old.filter((id) => !ids.includes(id)))
  }, [])
  const [focus, setFocus] = useState<CanvasFocus | null>(null)
  const [highlight, setHighlight] = useState<Highlight | null>(null)
  const [scratchpad, setScratchpad] = useState({
    open: false,
  })
  const [cryo, setCryo] = useState<"closed" | "active" | "background">("closed")
  const cryoOpen = cryo !== "closed"
  const setCryoOpen = (open: boolean) => setCryo(open ? "active" : "closed")
  const [prefsOpen, setPrefsOpen] = useState(false)
  const [miniMap, setMiniMap] = useState(false)
  const [convertId, setConvertId] = useState<string | null>(null)
  const order = useRef<Panel[]>([])
  const seq = useRef(0)
  const next = () => ++seq.current

  const boardTrack: Track = boardProject?.boardMode === "custom" ? "project" : "global"

  const raise = useCallback((panel: Panel) => {
    order.current = [panel, ...order.current.filter((p) => p !== panel)]
  }, [])
  const drop = useCallback((panel: Panel) => {
    order.current = order.current.filter((p) => p !== panel)
  }, [])

  useEffect(() => {
    if (!highlight) return
    const timer = setTimeout(() => setHighlight(null), 1600)
    return () => clearTimeout(timer)
  }, [highlight])

  const setView = useCallback((v: View, taskId?: string) => {
    exitBrush()
    transfer.begin(v, taskId)
    if (v === "board") {
      setArrivals([])
      setFocus(null)
    } else {
      setBoardDragging(false)
    }
    setViewState(v)
    if (!linkedProject) history.replaceState(null, "", "/" + v)
  }, [transfer, linkedProject])

  const discardInspector = useCallback(() => {
    inspectRef.current = null
    opener.current = null
    setInspect(null)
    drop("inspector")
  }, [drop])

  // Also handles old links and projects removed in another tab. Don't silently
  // reselect a project when it later reappears in the list.
  useLayoutEffect(() => {
    if (choice !== space) {
      choose("none")
      localStorage.setItem("remy.space", "none")
      setArrivals([])
      setFocus(null)
      setConvertId(null)
      setScratchpad({ open: false })
      drop("scratchpad")
    }
    if (selectedFilter !== boardFilter) setBoardFilter("all")
    const target = inspectRef.current
    const missing = (id?: string | null) => id && !projects.some((p) => p.id === id)
    const inspectorRemoved = missing(target?.projectId)
    if (inspectorRemoved || (choice !== space && target?.projectId === undefined)) discardInspector()
    if (missing(boardFocus?.projectId)) setBoardFocus(null)
    if (choice !== space || selectedFilter !== boardFilter || inspectorRemoved) {
      setHighlight(null)
      transfer.cancel()
    }
  }, [projects, choice, space, selectedFilter, boardFilter, boardFocus, discardInspector, drop, transfer])

  // The view owns its writes even while the user is interacting with the fridge.
  // Only the shortcut and More menu follow the active panel.
  const viewScope = view === "board" ? boardFilter : space
  useLayoutEffect(() => setHistoryScope(viewScope), [viewScope])
  const historyScope = cryo === "active" ? "all" : viewScope
  function historySurface(panel: "view" | "cryo") {
    if (!cryoOpen) return
    const activate = () => setCryo(panel === "cryo" ? "active" : "background")
    return { onPointerDownCapture: activate, onFocusCapture: activate }
  }
  const flushNudges = useRef<(() => void) | null>(null)
  const historyTail = useRef(Promise.resolve())
  const [historyRevision, setHistoryRevision] = useState(0)
  const prepareHistory = useCallback(() => {
    if (historyScope === currentScope) flushNudges.current?.()
    return waitForWrites(historyScope)
  }, [historyScope])
  const runHistory = useCallback((direction: HistoryDirection, expectedId?: string) => {
    const ready = prepareHistory()
    // Resolve the top at execution time so consecutive key presses take consecutive steps.
    historyTail.current = historyTail.current.then(async () => {
      if (!(await ready)) return
      const entry = historyState(historyScope)?.[direction]
      if (!entry || (expectedId && entry.id !== expectedId)) return
      let result: { label: string }
      try {
        result = await api("/history/" + direction, "POST", { id: entry.id }, { scope: historyScope })
      } catch (error) {
        if (error instanceof ApiFailure && error.status === 409)
          invalidateEntry(historyScope, direction, entry)
        toast.error(error instanceof Error ? error.message : "操作失败，请重试")
        await refreshWorkbench()
        return
      }
      if (currentScope === historyScope) {
        discardInspector()
        setArrivals([])
        setFocus(null)
        setHighlight(null)
        setHistoryRevision((previous) => previous + 1)
      }
      await refreshWorkbench()
      toast.success((direction === "undo" ? "已撤销" : "已重做") + result.label)
    })
  }, [historyScope, prepareHistory, discardInspector])

  const switchSpace = (id: string) => {
    if (id !== space) exitBrush()
    choose(id)
    localStorage.setItem("remy.space", id)
    if (id !== space) {
      setArrivals([])
      setConvertId(null)
      discardInspector()
      setFocus(null)
    }
  }

  const openInspector = useCallback((n: NodeLink | null, trigger?: HTMLElement | null) => {
    const wasOpen = !!inspectRef.current
    if (!n) {
      const previous = opener.current
      discardInspector()
      if (wasOpen) previous?.focus({ preventScroll: true })
      return
    }
    const source = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    if (source && !source.closest(".canvas-inspector, .inspector, .detail-subpanel"))
      opener.current = source
    inspectRef.current = n
    setInspect(n)
    raise("inspector")
  }, [discardInspector, raise])
  const closeInspector = useCallback((id: string) => {
    if (inspectRef.current?.id === id) openInspector(null)
  }, [openInspector])

  const finishCanvasFocus = useCallback((seq: number) => {
    setFocus((pending) => pending?.seq === seq ? null : pending)
  }, [])
  const focusCanvas = (target: Omit<CanvasFocus, "seq" | "space">, destination = space) => {
    setView("canvas", target.ids?.length === 1 ? target.ids[0] : undefined)
    setFocus({ ...target, space: destination, seq: next() })
  }

  const locateOnCanvas = (n: Locatable) => {
    switchSpace(n.projectId ?? "none")
    discardInspector()
    focusCanvas({ ids: [n.id] }, n.projectId ?? "none")
    setHighlight({ id: n.id, seq: next() })
  }

  const previewMerge = (group: CryoSuggestion) => {
    const destination = group.projectId ?? "none"
    switchSpace(destination)
    discardInspector()
    focusCanvas({ ids: group.nodeIds, select: true, mergePreview: true }, destination)
  }

  const locateBoardTask = (id: string) => {
    const target = { id, seq: next() }
    setHighlight(target)
    setBoardLocate(target)
  }

  const openInKitchen = (target: {
    taskId?: string
    requirementId?: string | null
    projectId: string | null
  }) => {
    const pid = target.projectId ?? "none"
    if (boardFilter !== "all" && boardFilter !== pid) setBoardFilter("all")
    setBoardFocus(target.requirementId ? { id: target.requirementId, projectId: target.projectId } : null)
    setView("board", target.taskId)
    if (target.taskId) locateBoardTask(target.taskId)
  }

  const toggleScratchpad = (open?: boolean) =>
    setScratchpad((s) => {
      const v = open ?? !s.open
      if (v) raise("scratchpad")
      else drop("scratchpad")
      return { ...s, open: v }
    })

  const closeTopmost = () => {
    if (getPaintState().brush) {
      exitBrush()
      return true
    }
    if (cryoOpen) {
      setCryoOpen(false)
      return true
    }
    const top = order.current[0]
    if (top === "inspector") openInspector(null)
    else if (top === "scratchpad") toggleScratchpad(false)
    return !!top
  }

  const resetAfterSeed = (fresh: Project[]) => {
    resetHistory()
    if (
      !["none", "all"].includes(boardFilter) &&
      !fresh.some((p) => p.id === boardFilter)
    )
      setBoardFilter("all")
    if (space !== "none" && !fresh.some((p) => p.id === space))
      switchSpace("none")
    setBoardFocus(null)
    openInspector(null)
  }

  return {
    historyScope, historySurface, prepareHistory, runHistory, historyRevision, flushNudges,
    arrivals, nodesCreated, consumeArrivals,
    headerHeight,
    setHeaderHeight,
    projects,
    projectMap: projectMapOf(projects),
    project,
    space,
    view,
    setView,
    transfer,
    switchSpace,
    boardFilter,
    setBoardFilter: (id: string) => {
      if (id !== boardFilter) exitBrush()
      setBoardFilter(id)
      if (id !== "all") setBoardFocus(null)
    },
    boardProject,
    boardTrack,
    boardZoom, setBoardZoom,
    boardDragging, setBoardDragging,
    inspectorWidth, setInspectorWidth,
    boardFocus: boardFocus?.id ?? null,
    setBoardFocus,
    boardLocate,
    setBoardLocate,
    locateBoardTask,
    projectDialog,
    openProjectDialog: (project?: Project) => setProjectDialog({ project }),
    closeProjectDialog: () => setProjectDialog(null),
    inspect,
    openInspector, closeInspector,
    focus,
    focusCanvas,
    finishCanvasFocus,
    locateOnCanvas,
    previewMerge,
    cryoOpen,
    setCryoOpen,
    openInKitchen,
    highlight,
    // Don't mount a new blank page while the deleted workspace closes.
    scratchpad: choice === space ? scratchpad : { open: false },
    toggleScratchpad,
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
      collapsed: settings.navCollapsed && !cryoOpen,
    },
  }
}

export type Workbench = ReturnType<typeof useWorkbenchValue>

export const PANEL = {
  dock: { expanded: 272, rail: 64, cryo: 432 },
  inspector: { width: 560, minSize: 360, rail: 44 },
  gap: 12,
} as const

export function dockWidth(wb: Workbench) {
  if (wb.cryoOpen) return PANEL.dock.cryo
  return wb.dock.collapsed ? PANEL.dock.rail : PANEL.dock.expanded
}

export function panelWidths(width: number, both: boolean, oppositeDock = 0, inspectorWidth: number = PANEL.inspector.width) {
  const cap = both ? (width - 36) / 2 : oppositeDock ? width - 36 - oppositeDock : width - 24
  return {
    left: Math.min(cap, Math.min(760, Math.max(540, width * 0.38 + 120))),
    right: Math.min(cap, inspectorWidth),
    cap,
  }
}

/** Horizontal space covered by floating panels, for fitting canvas content into the visible area. */
export function dockHidden(wb: Workbench, drawerOpen: boolean) {
  return wb.dock.side === "right" ? drawerOpen : wb.scratchpad.open
}

export function coveredInsets(wb: Workbench, narrow: boolean, width: number, drawerOpen: boolean) {
  const g = PANEL.gap * 2
  const dock = narrow || dockHidden(wb, drawerOpen) ? 0 : dockWidth(wb)
  const size = panelWidths(width, !narrow && wb.scratchpad.open && drawerOpen, dock, wb.inspectorWidth)
  if (narrow) return { left: g, right: g, size }
  return {
    size,
    left: wb.scratchpad.open
      ? size.left + g
      : wb.dock.side === "left" && dock
        ? dock + g
        : g,
    right: drawerOpen
      ? size.right + g
      : wb.dock.side === "right" && dock
        ? dock + g
        : g,
  }
}
export const WorkbenchContext = createContext<Workbench | null>(null)
export const InlineDetailRail = createContext(false)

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
