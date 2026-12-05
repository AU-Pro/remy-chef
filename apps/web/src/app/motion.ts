export const SPRING = {
  type: "spring",
  visualDuration: 0.25,
  bounce: 0,
} as const
export const REVEAL = { duration: 0.2, ease: [0.22, 1, 0.36, 1] } as const
export const EXIT = { duration: 0.15, ease: [0.22, 1, 0.36, 1] } as const
export const FADE = { duration: 0.15 } as const
export const VIEW_IN = { duration: 0.2, ease: [0.22, 1, 0.36, 1] } as const
export const VIEW_OUT = { duration: 0.15 } as const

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
