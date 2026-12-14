import { useId } from "react"

export const ink = "var(--rh-ink)"
export const cream = "var(--rh-cream)"
export const shadow = "var(--rh-cream-deep)"
export const white = "var(--rh-white)"
export const red = "var(--rh-vermilion)"
export const gold = "var(--rh-mustard)"
export const blue = "var(--rh-cobalt)"

// Keep the paper edge attached to each moving silhouette, even at small sizes.
export function Cutout({ d, fill }: { d: string; fill: string }) {
  return (
    <>
      <path d={d} stroke={cream} strokeWidth="8" />
      <path d={d} fill={fill} />
    </>
  )
}

export function Hose({ d }: { d: string }) {
  return (
    <>
      <path d={d} stroke={cream} strokeWidth="12" />
      <path d={d} strokeWidth="7.5" />
    </>
  )
}

export function Eyes({ transform, gaze }: { transform: string; gaze?: string }) {
  return (
    <g transform={transform}>
      <g className="corner-blink" fill={white} strokeWidth="2">
        <ellipse cx="-7.5" cy="0" rx="8.5" ry="11.5" />
        <ellipse cx="7.5" cy="-.6" rx="7.8" ry="11.2" />
        <g className={gaze} fill={ink} stroke="none">
          <path d="M-2 -3Q-3 -8 -7 -8C-14 -8 -14 9 -7 9Q-2 9 -2 1L-7 0Z" />
          <path d="M13 -4Q12 -9 8 -9C1 -9 1 8 8 8Q13 8 13 0L8 -1Z" />
        </g>
      </g>
    </g>
  )
}

export function Shoe({ transform, fill = ink }: { transform: string; fill?: string }) {
  return (
    <g transform={transform}>
      <Cutout fill={fill} d="M-6 1Q-10 5 -9 13Q-8 17 4 17C15 18 23 16 24 11C26 0 15 -5 7 3L5 0Z" />
      <path fill={shadow} strokeWidth="1.8" d="M-9 11C-2 14 17 14 24 10Q25 18 6 18Q-12 18 -9 11Z" />
      <path fill={white} d="M-7 -3Q-1 -1 5 -4Q10 -4 8 2Q2 6 -7 3Q-11 0 -7 -3Z" strokeWidth="2.2" />
      <path d="M12 4Q16 1 19 5" stroke={white} strokeWidth="2.3" />
    </g>
  )
}

export function Spark({ transform }: { transform: string }) {
  return (
    <g transform={transform}>
      <path d="M0 -10Q1 -2 8 0Q1 1 0 10Q-1 1 -8 0Q-1 -2 0 -10Z" stroke={cream} strokeWidth="6" />
      <path d="M0 -10Q1 -2 8 0Q1 1 0 10Q-1 1 -8 0Q-1 -2 0 -10Z" fill={gold} strokeWidth="2" />
    </g>
  )
}

// Only the leading edge of the ink moves. Letters already on the paper keep their shape.
export function InkLine({ className, width, d }: { className: string; width: number; d: string }) {
  const clip = useId()
  return (
    <>
      <clipPath id={clip}>
        <rect className={className} x="-2" y="-10" width={width + 4} height="20" />
      </clipPath>
      <path clipPath={`url(#${clip})`} d={d} />
    </>
  )
}
