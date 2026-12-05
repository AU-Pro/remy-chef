import { useEffect, useRef } from "react"

const layers =
  '[data-slot="dialog-content"],[data-slot="alert-dialog-content"],[data-slot="sheet-content"],[role="menu"],[role="listbox"]'

export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform)
export const modKey = () => (isMac() ? "⌘" : "Ctrl")

/** ⌘J toggles the MD 写入板; Esc closes the topmost floating panel unless a Base UI layer owns the key. */
export function useHotkeys(handlers: {
  toggleScratchpad: () => void
  closeTopmost: () => boolean
}) {
  const ref = useRef(handlers)
  ref.current = handlers
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault()
        ref.current.toggleScratchpad()
        return
      }
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !document.querySelector(layers) &&
        ref.current.closeTopmost()
      )
        e.preventDefault()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
}
