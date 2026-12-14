import { useEffect, useRef, useState, useSyncExternalStore, type ComponentProps } from "react"

const visibility = new Map<Element, (visible: boolean) => void>()
let observer: IntersectionObserver | undefined
const motionListeners = new Set<() => void>()
let media: MediaQueryList | undefined
const motionAllowed = () => !document.hidden && !(media ??= matchMedia("(prefers-reduced-motion: reduce)")).matches
const notifyMotion = () => motionListeners.forEach((notify) => notify())
const subscribe = (notify: () => void) => {
  if (!motionListeners.size) {
    media ??= matchMedia("(prefers-reduced-motion: reduce)")
    media.addEventListener("change", notifyMotion)
    document.addEventListener("visibilitychange", notifyMotion)
  }
  motionListeners.add(notify)
  return () => {
    motionListeners.delete(notify)
    if (!motionListeners.size) {
      media?.removeEventListener("change", notifyMotion)
      document.removeEventListener("visibilitychange", notifyMotion)
    }
  }
}
export const useMotionAllowed = () => useSyncExternalStore(subscribe, motionAllowed, () => false)

export function Scene({ paused = false, onVisible, ...props }: ComponentProps<"span"> & {
  paused?: boolean
  onVisible?: () => void
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const allowed = useMotionAllowed()
  const active = allowed && !paused
  useEffect(() => {
    if (!active) {
      // Resuming must wait for a fresh observation before spending a completion star.
      setVisible(false)
      return
    }
    const element = ref.current!
    observer ??= new IntersectionObserver((entries) => {
      for (const entry of entries) visibility.get(entry.target)?.(entry.isIntersecting)
    })
    visibility.set(element, setVisible)
    observer.observe(element)
    return () => {
      observer?.unobserve(element)
      visibility.delete(element)
    }
  }, [active])
  const playing = active && visible
  useEffect(() => {
    if (playing) onVisible?.()
  }, [playing, onVisible])
  return <span {...props} ref={ref} aria-hidden="true" data-scene-playing={playing} data-scene-static={!active} />
}

export const paint = (name: string) => "var(--scene-" + name + ")"
