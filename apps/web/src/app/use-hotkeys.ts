import { useEffect, useEffectEvent, useRef, type RefObject } from "react"
import type { HistoryDirection } from "@/lib/history"
import { cancelBrush, getPaintState } from "./use-card-paint"

// Base UI keeps some listboxes mounted while closed and during the exit transition.
const popups = [
  '[data-slot="dialog-content"][data-open]',
  '[data-slot="alert-dialog-content"][data-open]',
  '[data-slot="select-content"][data-open]',
  '[role="menu"][data-open]',
].join(",")
const sheet = '[data-slot="sheet-content"][data-open]'
const layers = [popups, sheet, '[data-rail-pinned="true"][data-open]'].join(",")
const deleteBlocked = [layers, '[data-slot="popover-content"][data-open]', '[data-dragging="true"]'].join(",")
const canvasTargets = ".react-flow__node, .react-flow__edge, .react-flow__nodesselection-rect, .react-flow__pane"
const historyBlocked = [
  popups,
  sheet + ":not(:has([data-cryo-panel]))",
  '[data-dragging="true"]',
].join(",")

function editing(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || target.matches(
    'textarea, select, input:not([type="radio"]):not([type="checkbox"]), [role="textbox"]',
  )
}

export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform)
export const modKey = () => (isMac() ? "⌘" : "Ctrl")

export function isHistoryShortcut(e: KeyboardEvent) {
  return (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "z"
}

export function useCanvasDelete(surface: RefObject<HTMLElement | null>, remove: () => boolean) {
  const removeSelection = useEffectEvent(remove)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Delete" && e.key !== "Backspace") return
      if (e.repeat || e.defaultPrevented || e.isComposing || e.keyCode === 229) return
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || editing(e.target)) return
      const root = surface.current
      if (!root || root.closest("[inert]") || document.querySelector(deleteBlocked)) return
      // A pointer selection can leave focus on body, an SVG edge, or the selection rectangle.
      const onCanvas = e.target instanceof Element && root.contains(e.target) && e.target.matches(canvasTargets)
      if (e.target !== document.body && !onCanvas) return
      if (removeSelection()) e.preventDefault()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [surface])
}

/** ⌘J toggles the 草稿簿; Esc closes the topmost floating panel unless a Base UI layer owns the key. */
export function useHotkeys(handlers: {
  runHistory: (direction: HistoryDirection) => void
  toggleScratchpad: () => void
  closeTopmost: () => boolean
}) {
  const ref = useRef(handlers)
  ref.current = handlers
  useEffect(() => {
    const onBrushEscape = (e: KeyboardEvent) => {
      if (!getPaintState().brush) return
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return
      e.preventDefault()
      e.stopImmediatePropagation()
      cancelBrush()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
      if (isHistoryShortcut(e)) {
        if (editing(e.target) || document.querySelector(historyBlocked)) return
        e.preventDefault()
        ref.current.runHistory(e.shiftKey ? "redo" : "undo")
        return
      }
      if (document.querySelector(layers)) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault()
        ref.current.toggleScratchpad()
        return
      }
      if (
        e.key === "Escape" &&
        ref.current.closeTopmost()
      )
        e.preventDefault()
    }
    window.addEventListener("keydown", onBrushEscape, true)
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("keydown", onBrushEscape, true)
      window.removeEventListener("keydown", onKey)
    }
  }, [])
}
