export const SPRING = {
  type: "spring",
  visualDuration: 0.25,
  bounce: 0,
} as const
export const REVEAL = { duration: 0.2, ease: [0.22, 1, 0.36, 1] } as const
export const EXIT = { duration: 0.15, ease: [0.22, 1, 0.36, 1] } as const
export const FADE = { duration: 0.15 } as const

// Both planes travel along the same axis. The canvas sits further back and
// the board comes forward, so reversing the route also reverses the depth.
export function workViewMotion(board: boolean, reduced: boolean) {
  const away = reduced ? {} : {
    x: board ? "6vw" : "-6vw", y: board ? "1vh" : "-1vh", scale: board ? 1.06 : 0.9,
  }
  return {
    initial: { opacity: 0, ...away },
    animate: {
      opacity: 1,
      x: 0, y: 0, scale: 1,
      transition: reduced ? FADE : { ...REVEAL, duration: 0.3 },
    },
    exit: { opacity: 0, ...away, transition: reduced ? FADE : REVEAL },
  }
}

type Offset = { x?: number; y?: number; scale?: number }

/** Panel entrance (opacity plus at most 16px / 0.96 scale) that degrades to a plain fade under reduced motion. */
export function reveal(reduced: boolean | null, from: Offset) {
  const rest: Offset = {}
  for (const key of Object.keys(from) as (keyof Offset)[])
    rest[key] = key === "scale" ? 1 : 0
  return {
    initial: { opacity: 0, ...from },
    animate: { opacity: 1, ...rest, transition: reduced ? FADE : REVEAL },
    exit: reduced
      ? { opacity: 0, transition: FADE }
      : { opacity: 0, ...from, transition: EXIT },
  }
}
