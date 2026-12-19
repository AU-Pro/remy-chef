import { CARD_WIDTH } from "@remy/shared"
import type { View } from "./workbench-state"

function taskAt(view: View, id: string) {
  const key = CSS.escape(id)
  const selector = view === "canvas"
    ? `.react-flow__node[data-id="${key}"] .flow-tile[data-kind=task]`
    : `[data-board-scroll] [data-slot=kanban-item][data-value="${key}"] .task-card`
  return document.querySelector<HTMLElement>(`[data-work-view=${view}]:not([inert]) ${selector}`)
}

// Both surfaces move while the card is airborne. Undo only the entering plane's
// transform, retaining the canvas zoom, the dock insets and the board's scroll.
function landingRect(card: HTMLElement) {
  const plane = card.closest<HTMLElement>("[data-work-view]")!
  const bounds = plane.getBoundingClientRect()
  const scale = bounds.width / plane.offsetWidth
  const r = card.getBoundingClientRect()
  return new DOMRect((r.x - bounds.x) / scale, (r.y - bounds.y) / scale, r.width / scale, r.height / scale)
}

function visible(card: HTMLElement) {
  const box = card.getBoundingClientRect()
  const centre = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
  return card.contains(centre)
}

// One inert pair of card faces, never an extra ReactFlow or Kanban tree. Each
// keeps its natural aspect ratio, including wrapped titles and longer lineage.
const faceWidth = CARD_WIDTH
function copyFace(card: HTMLElement) {
  const copy = card.cloneNode(true) as HTMLElement
  copy.querySelectorAll("[id]").forEach((element) => element.removeAttribute("id"))
  copy.querySelector(".remy-highlight")?.remove()
  copy.classList.remove("plop")
  const face = document.createElement("div")
  face.className = "transfer-face"
  face.style.width = card.offsetWidth + "px"
  face.style.transform = `translate(-50%, -50%) scale(${faceWidth / card.offsetWidth})`
  const density = card.closest("[data-board-density]")?.getAttribute("data-board-density")
  if (density) {
    face.dataset.boardDensity = density
    const style = getComputedStyle(card)
    for (const key of ["bg", "border-color", "radius", "px", "py"]) {
      const property = "--frame-panel-" + key
      face.style.setProperty(property, style.getPropertyValue(property))
    }
  }
  face.append(copy)
  return face
}

function pose(x: number, y: number, width: number, tilt = 0) {
  return `translate3d(${x}px, ${y}px, 0) rotate(${tilt}deg) scale(${width / faceWidth})`
}

function trajectory(from: DOMRect, to: DOMRect, destination: View) {
  const x = from.x + from.width / 2
  const y = from.y + from.height / 2
  const dx = to.x + to.width / 2 - x
  const dy = to.y + to.height / 2 - y
  const distance = Math.hypot(dx, dy)
  const lift = Math.min(112, 52 + distance * 0.1, Math.max(0, y + dy / 2 - 156))
  const peakWidth = Math.min(innerWidth - 28, Math.max(faceWidth, from.width, to.width))
  const turn = destination === "board" ? 1 : -1
  // Sample a shallow arc once. The compositor plays it without React updates
  // or layout reads, even when the two card centres almost coincide.
  const frames = Array.from({ length: 31 }, (_, i) => {
    const t = i / 30
    const progress = t * t * (3 - 2 * t)
    const air = 4 * progress * (1 - progress)
    const width = from.width + (to.width - from.width) * progress
    const size = width + (peakWidth - width) * air * air
    const tilt = turn * air * (7 * t - 6)
    return { transform: pose(x + dx * progress, y + dy * progress - lift * air, size, tilt) }
  })
  return { frames, duration: Math.min(640, 480 + distance * 0.2) }
}

type Transfer = { id: string; destination: View; ready: () => void; cancel: () => void }

export function createTaskTransfer() {
  let current: Transfer | undefined

  function begin(destination: View, id?: string) {
    current?.cancel()
    if (!id) return
    const source = taskAt(destination === "board" ? "canvas" : "board", id)
    if (!source) return
    const keyboard = source.contains(document.activeElement) && document.activeElement?.matches(":focus-visible")
    const reduced = matchMedia("(prefers-reduced-motion: reduce)")
    const animate = !reduced.matches && visible(source)
    if (!animate && !keyboard) return

    const host = source.closest("main")!
    const origin = source.parentElement!
    const start = source.getBoundingClientRect()
    const carrier = document.createElement("div")
    const first = animate ? copyFace(source) : null
    if (first) {
      carrier.className = "task-transfer"
      carrier.inert = true
      carrier.setAttribute("aria-hidden", "true")
      carrier.dataset.taskId = id
      carrier.style.transform = pose(start.x + start.width / 2, start.y + start.height / 2, start.width)
      carrier.append(first)
      host.append(carrier)
      origin.dataset.departing = ""
      host.dataset.flyingTo = destination
    }

    let frame = 0
    const events = new AbortController()
    const { signal } = events
    // Fall back to the regular loading / highlight states on a slow or missing target.
    const timeout = window.setTimeout(cancel, 800)
    function cancel() {
      if (signal.aborted) return
      events.abort()
      window.clearTimeout(timeout)
      cancelAnimationFrame(frame)
      carrier.remove()
      delete origin.dataset.departing
      delete host.dataset.flyingTo
      current = undefined
    }
    for (const event of ["resize", "pointerdown", "keydown", "wheel"])
      window.addEventListener(event, cancel, { signal, capture: true, passive: true })
    reduced.addEventListener("change", cancel, { signal })
    document.addEventListener("visibilitychange", cancel, { signal })

    function play(taskId: string) {
      const target = taskAt(destination, taskId)
      if (target) target.scrollIntoView({ block: "nearest", inline: "center" })
      if (!target || !visible(target)) {
        if (!signal.aborted) frame = requestAnimationFrame(() => play(taskId))
        return
      }
      if (keyboard && (document.activeElement === document.body || origin.contains(document.activeElement))) {
        const focus = destination === "board" ? target.querySelector<HTMLElement>("button.task-title") : target.parentElement
        focus?.focus({ preventScroll: true })
      }
      if (!first) return cancel()
      window.clearTimeout(timeout)
      const end = landingRect(target)
      const scroll = target.closest("[data-board-scroll]")
      const left = scroll?.scrollLeft
      const top = scroll?.scrollTop
      scroll?.addEventListener("scroll", () => {
        if (scroll.scrollLeft !== left || scroll.scrollTop !== top) cancel()
      }, { signal })

      const last = copyFace(target)
      carrier.append(last)
      const { frames, duration } = trajectory(start, end, destination)
      carrier.style.setProperty("--flight-duration", duration + "ms")
      const options = { duration, fill: "both" as const }
      // Show the board face for most of the trip, carrying its origin and
      // requirement with the task in both directions.
      const change = destination === "board" ? 0.26 : 0.74
      first.animate([
        { opacity: 1, offset: change - 0.04 },
        { opacity: 0, offset: change + 0.08 },
        { opacity: 0 },
      ], options)
      last.animate([
        { opacity: 0 },
        { opacity: 0, offset: change - 0.08 },
        { opacity: 1, offset: change + 0.04 },
      ], options)
      carrier.animate(frames, options).onfinish = cancel
    }

    current = {
      id, destination, cancel,
      ready: () => {
        if (!frame && !signal.aborted) frame = requestAnimationFrame(() => play(id))
      },
    }
  }

  return {
    begin,
    cancel: () => current?.cancel(),
    forTask(view: View, id: string) {
      return current?.destination === view && current.id === id ? current : null
    },
  }
}
