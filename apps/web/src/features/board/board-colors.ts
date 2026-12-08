import { ColorToken } from "@remy/shared"
import type { CSSProperties } from "react"

export const colorLabels: Record<ColorToken, string> = {
  muted: "岩雾",
  primary: "薰衣草",
  info: "天青",
  warning: "琥珀",
  success: "薄荷",
  destructive: "玫瑰",
}
export const boardColors = ColorToken.options

export function laneStyle(color: ColorToken | null): CSSProperties {
  const tone = "--board-tone-" + (color ?? "muted")
  return {
    "--frame-radius": "14px",
    "--frame-border-color": `var(${tone}-border-strong)`,
    "--lane-title": `var(${tone}-title)`,
    backgroundColor: `var(${tone}-surface)`,
  } as CSSProperties
}
