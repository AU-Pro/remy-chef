import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { toast } from "sonner"

export type BoardDensity = "compact" | "standard" | "expanded"

export const DENSITY_KEY = "remy.board.density.v1"
export const DENSITY_ORDER: BoardDensity[] = ["compact", "standard", "expanded"]
export const DENSITY_LABEL: Record<BoardDensity, string> = {
  compact: "紧凑",
  standard: "标准",
  expanded: "宽览",
}

const TOAST_ID = "board-density"

export function readStoredDensity(): BoardDensity {
  const value = localStorage.getItem(DENSITY_KEY)
  return value === "compact" || value === "expanded" || value === "standard" ? value : "standard"
}

export function wheelPixels(delta: number, mode: number, pageHeight: number) {
  if (mode === 1) return delta * 16
  if (mode === 2) return delta * pageHeight
  return delta
}

export function stepDensity(current: BoardDensity, direction: 1 | -1): BoardDensity {
  const index = DENSITY_ORDER.indexOf(current)
  return DENSITY_ORDER[Math.max(0, Math.min(DENSITY_ORDER.length - 1, index + direction))]
}

export function createDensityAccumulator() {
  let sum = 0
  let lastDir = 0
  let lastAt = 0
  let coolUntil = 0
  let gestureBase: number | null = null
  let gesturing = false
  return {
    wheel(delta: number, now: number) {
      if (gesturing) return 0
      if (now < coolUntil) return 0
      const dir = delta === 0 ? 0 : delta > 0 ? 1 : -1
      if (!dir) return 0
      if (dir !== lastDir || now - lastAt > 180) sum = 0
      lastDir = dir
      lastAt = now
      sum += delta
      if (Math.abs(sum) < 60) return 0
      sum = 0
      coolUntil = now + 250
      return dir > 0 ? -1 : 1
    },
    gestureStart(scale: number) {
      gesturing = true
      gestureBase = scale
    },
    gestureChange(scale: number, now: number) {
      if (!gesturing || gestureBase == null || now < coolUntil) return 0
      const ratio = scale / gestureBase
      if (ratio >= 1.15) {
        gestureBase = scale
        coolUntil = now + 250
        return 1
      }
      if (ratio <= 0.87) {
        gestureBase = scale
        coolUntil = now + 250
        return -1
      }
      return 0
    },
    gestureEnd() {
      gesturing = false
      gestureBase = null
    },
  }
}

function firstVisibleTask(scroll: HTMLElement) {
  const viewport = scroll.getBoundingClientRect()
  const top = scroll.querySelector("[data-board-header]")?.getBoundingClientRect().bottom ?? viewport.top
  for (const item of scroll.querySelectorAll<HTMLElement>("[data-slot=kanban-item][data-value]")) {
    const rect = item.getBoundingClientRect()
    // A wider density may clip this same card's right edge on narrow boards.
    if (rect.top >= top && rect.left >= viewport.left &&
        rect.left < viewport.left + scroll.clientWidth && rect.bottom <= viewport.top + scroll.clientHeight) {
      const lane = item.closest<HTMLElement>("[data-lane-scroll]")
      const laneRect = lane?.getBoundingClientRect()
      if (laneRect && (rect.top < laneRect.top || rect.bottom > laneRect.bottom)) continue
      return {
        id: item.dataset.value!,
        top: rect.top - viewport.top,
        left: rect.left - viewport.left,
        laneId: lane?.dataset.laneScroll,
        laneOffsetTop: laneRect && rect.top - laneRect.top,
      }
    }
  }
  return null
}

type TaskAnchor = ReturnType<typeof firstVisibleTask>

function taskElement(scroll: HTMLElement, id: string) {
  return scroll.querySelector(`[data-slot=kanban-item][data-value="${CSS.escape(id)}"]`)
}

function readingAnchor(scroll: HTMLElement, previous: TaskAnchor) {
  // Compact cards can reveal another full card above the one we just positioned.
  // Keep reading the same card until scrolling or a layout change moves it.
  if (previous && !previous.laneId) {
    const rect = taskElement(scroll, previous.id)?.getBoundingClientRect()
    const viewport = scroll.getBoundingClientRect()
    if (rect && Math.abs(rect.top - viewport.top - previous.top) <= 1 &&
        Math.abs(rect.left - viewport.left - previous.left) <= 1) return previous
  }
  return firstVisibleTask(scroll)
}

function blockedTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  return !!target.closest(
    'input, textarea, select, [contenteditable="true"], [data-slot="dialog-content"], [data-dragging="true"]',
  )
}

export function useBoardDensity({
  enabled,
  zoom,
  dragging,
  scrollRef,
  onBeforeChange,
}: {
  enabled: boolean
  zoom: number
  dragging: boolean
  scrollRef: { current: HTMLElement | null }
  onBeforeChange?: () => void
}) {
  const [density, setDensityState] = useState<BoardDensity>(() =>
    typeof localStorage === "undefined" ? "standard" : readStoredDensity(),
  )
  const densityRef = useRef(density)
  densityRef.current = density
  const draggingRef = useRef(dragging)
  draggingRef.current = dragging
  const acc = useRef(createDensityAccumulator())

  const anchor = useRef<TaskAnchor>(null)
  const lastRestored = useRef<TaskAnchor>(null)
  useLayoutEffect(() => {
    const scroll = scrollRef.current
    const saved = anchor.current
    anchor.current = null
    if (!scroll || !saved) return
    const item = taskElement(scroll, saved.id)
    if (!item) return
    // Restore the independent lane first, then measure the remaining board displacement.
    if (saved.laneId && saved.laneOffsetTop !== undefined) {
      const lane = item.closest<HTMLElement>(`[data-lane-scroll="${CSS.escape(saved.laneId)}"]`)
      if (lane) {
        // Client rectangles include CSS zoom. Lane scrollTop is in unscaled pixels.
        const offset = item.getBoundingClientRect().top - lane.getBoundingClientRect().top
        lane.scrollTop += (offset - saved.laneOffsetTop) / zoom
      }
    }
    const viewport = scroll.getBoundingClientRect()
    const rect = item.getBoundingClientRect()
    scroll.scrollBy(rect.left - viewport.left - saved.left, rect.top - viewport.top - saved.top)
    lastRestored.current = saved
  }, [density, scrollRef, zoom])

  const apply = useCallback((next: BoardDensity, announce: boolean) => {
    if (next === densityRef.current) return
    onBeforeChange?.()
    anchor.current = scrollRef.current && readingAnchor(scrollRef.current, lastRestored.current)
    densityRef.current = next
    setDensityState(next)
    localStorage.setItem(DENSITY_KEY, next)
    if (announce) toast(DENSITY_LABEL[next] + "密度", { id: TOAST_ID })
  }, [onBeforeChange, scrollRef])

  const setDensity = useCallback((next: BoardDensity) => apply(next, true), [apply])

  useEffect(() => {
    if (!enabled) return
    const node = scrollRef.current
    if (!node) return
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) {
        if (event.shiftKey && !event.deltaX && event.deltaY) {
          node.scrollLeft += event.deltaY
          event.preventDefault()
        }
        return
      }
      event.preventDefault()
      if (draggingRef.current || blockedTarget(event.target)) return
      const pixels = wheelPixels(event.deltaY, event.deltaMode, node.clientHeight)
      const step = acc.current.wheel(pixels, performance.now())
      if (step) apply(stepDensity(densityRef.current, step as 1 | -1), true)
    }
    const onGestureStart = (event: Event) => {
      const gesture = event as Event & { scale?: number }
      event.preventDefault()
      acc.current.gestureStart(gesture.scale ?? 1)
    }
    const onGestureChange = (event: Event) => {
      const gesture = event as Event & { scale?: number }
      event.preventDefault()
      if (draggingRef.current || blockedTarget(event.target)) return
      const step = acc.current.gestureChange(gesture.scale ?? 1, performance.now())
      if (step) apply(stepDensity(densityRef.current, step as 1 | -1), true)
    }
    const onGestureEnd = () => acc.current.gestureEnd()
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return
      if (blockedTarget(event.target) || draggingRef.current) return
      const map: Record<string, BoardDensity> = { Digit1: "compact", Digit2: "standard", Digit3: "expanded" }
      const next = map[event.code]
      if (!next) return
      event.preventDefault()
      apply(next, true)
    }
    node.addEventListener("wheel", onWheel, { passive: false })
    node.addEventListener("gesturestart", onGestureStart, { passive: false })
    node.addEventListener("gesturechange", onGestureChange, { passive: false })
    node.addEventListener("gestureend", onGestureEnd)
    window.addEventListener("keydown", onKey)
    return () => {
      node.removeEventListener("wheel", onWheel)
      node.removeEventListener("gesturestart", onGestureStart)
      node.removeEventListener("gesturechange", onGestureChange)
      node.removeEventListener("gestureend", onGestureEnd)
      window.removeEventListener("keydown", onKey)
    }
  }, [apply, enabled, scrollRef])

  return { density, setDensity }
}
