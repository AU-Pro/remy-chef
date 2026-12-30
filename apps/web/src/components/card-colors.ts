import {
  CardSwatch,
  HexColor,
  ProjectPreset,
  type CardColor,
  type CardWash,
  type Project,
  type ProjectColor,
} from "@remy/shared"
import type { CSSProperties } from "react"
import { PROJECT_COLORS, projectColorOf as hashedProjectColor } from "./project-identity"

export const cardSwatches = CardSwatch.options

export const cardColorLabels = new Map<CardSwatch, string>([
  ["muted", "岩雾"],
  ["primary", "薰衣草"],
  ["blue", "海蓝"],
  ["info", "天青"],
  ["teal", "松石"],
  ["success", "薄荷"],
  ["lime", "青柠"],
  ["citron", "柠黄"],
  ["warning", "琥珀"],
  ["tangerine", "蜜橘"],
  ["mocha", "摩卡"],
  ["destructive", "玫瑰"],
  ["pink", "樱粉"],
  ["plum", "梅紫"],
])

const swatchHex = new Map<CardSwatch, { light: string; dark: string }>([
  ["muted", { light: "#64748B", dark: "#94A3B8" }],
  ["primary", { light: "#8B5CF6", dark: "#A78BFA" }],
  ["blue", { light: "#407AEA", dark: "#7DAAFD" }],
  ["info", { light: "#0EA5E9", dark: "#7DD3FC" }],
  ["teal", { light: "#009B97", dark: "#50CEC9" }],
  ["success", { light: "#10B981", dark: "#6EE7B7" }],
  ["lime", { light: "#73AB3B", dark: "#A2DB71" }],
  ["citron", { light: "#BEAD18", dark: "#E5D450" }],
  ["warning", { light: "#D9940C", dark: "#FBBF24" }],
  ["tangerine", { light: "#EA7125", dark: "#FF9D56" }],
  ["mocha", { light: "#96684F", dark: "#CC9B7A" }],
  ["destructive", { light: "#F43F5E", dark: "#FB7185" }],
  ["pink", { light: "#DB509A", dark: "#F583C1" }],
  ["plum", { light: "#AD45BF", dark: "#D88AEC" }],
])

const projectPresetHex = new Map<ProjectPreset, { light: string; dark: string }>([
  ["slate", { light: "#64748B", dark: "#94A3B8" }],
  ["blue", { light: "#3B82F6", dark: "#60A5FA" }],
  ["cyan", { light: "#06B6D4", dark: "#22D3EE" }],
  ["teal", { light: "#14B8A6", dark: "#2DD4BF" }],
  ["emerald", { light: "#10B981", dark: "#34D399" }],
  ["amber", { light: "#F59E0B", dark: "#FBBF24" }],
  ["orange", { light: "#F97316", dark: "#FB923C" }],
  ["rose", { light: "#F43F5E", dark: "#FB7185" }],
  ["violet", { light: "#8B5CF6", dark: "#A78BFA" }],
  ["pink", { light: "#EC4899", dark: "#F472B6" }],
])

const MUTED = swatchHex.get("muted")!

export type TonePair = { light: string; dark: string }

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function srgbToLinear(channel: number) {
  const c = channel / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

function linearToSrgb(channel: number) {
  const c = channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055
  return clamp(Math.round(c * 255), 0, 255)
}

function hexToRgb(hex: string) {
  return {
    r: Number.parseInt(hex.slice(1, 3), 16),
    g: Number.parseInt(hex.slice(3, 5), 16),
    b: Number.parseInt(hex.slice(5, 7), 16),
  }
}

function rgbToHex(r: number, g: number, b: number) {
  return "#" + [r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("").toUpperCase()
}

type Oklch = { L: number; C: number; h: number }

function rgbToOklch(r: number, g: number, b: number): Oklch {
  const lr = srgbToLinear(r)
  const lg = srgbToLinear(g)
  const lb = srgbToLinear(b)
  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb
  const l_ = Math.cbrt(l)
  const m_ = Math.cbrt(m)
  const s_ = Math.cbrt(s)
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_
  const b2 = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_
  return { L, C: Math.hypot(a, b2), h: Math.atan2(b2, a) }
}

function oklchToLinear({ L, C, h }: Oklch) {
  const a = C * Math.cos(h)
  const b = C * Math.sin(h)
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.291485548 * b
  const l = l_ ** 3
  const m = m_ ** 3
  const s = s_ ** 3
  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  }
}

function inSrgb({ r, g, b }: { r: number; g: number; b: number }) {
  return r >= -1e-4 && r <= 1 + 1e-4 && g >= -1e-4 && g <= 1 + 1e-4 && b >= -1e-4 && b <= 1 + 1e-4
}

function oklchToHex(color: Oklch) {
  let chroma = color.C
  let linear = oklchToLinear({ ...color, C: chroma })
  if (!inSrgb(linear)) {
    let low = 0
    let high = chroma
    for (let i = 0; i < 18; i++) {
      const mid = (low + high) / 2
      const sample = oklchToLinear({ ...color, C: mid })
      if (inSrgb(sample)) low = mid
      else high = mid
    }
    chroma = low
    linear = oklchToLinear({ ...color, C: chroma })
  }
  return rgbToHex(linearToSrgb(linear.r), linearToSrgb(linear.g), linearToSrgb(linear.b))
}

export function parseHex(value: unknown): string | null {
  if (typeof value !== "string") return null
  const parsed = HexColor.safeParse(value)
  return parsed.success ? parsed.data.toUpperCase() : null
}

export function isCardSwatch(value: unknown): value is CardSwatch {
  return typeof value === "string" && CardSwatch.safeParse(value).success
}

export function safeCardColor(value: unknown): CardColor | null {
  if (value == null) return null
  if (isCardSwatch(value)) return value
  return parseHex(value)
}

export function safeCardWash(value: unknown): CardWash | null {
  return value === "deeper" || value === "fade" ? value : null
}

/** Display-only OKLCH clamp. Stored HEX stays unchanged. */
export function regularizeHex(hex: string, theme: "light" | "dark"): string {
  const parsed = parseHex(hex)
  if (!parsed) return theme === "dark" ? MUTED.dark : MUTED.light
  const { r, g, b } = hexToRgb(parsed)
  const oklch = rgbToOklch(r, g, b)
  const L = clamp(oklch.L, theme === "light" ? 0.58 : 0.7, theme === "light" ? 0.74 : 0.84)
  const C = oklch.C < 0.0008 ? 0 : Math.min(oklch.C, 0.19)
  return oklchToHex({ L, C, h: oklch.h })
}

export function swatchTone(name: unknown): TonePair {
  if (isCardSwatch(name)) return swatchHex.get(name) ?? MUTED
  return MUTED
}

export function displayTone(color: unknown): TonePair {
  const safe = safeCardColor(color)
  if (!safe) return MUTED
  if (isCardSwatch(safe)) return swatchTone(safe)
  return { light: regularizeHex(safe, "light"), dark: regularizeHex(safe, "dark") }
}

function presetTone(color: ProjectColor | null): TonePair {
  if (!color) return MUTED
  if (ProjectPreset.safeParse(color).success) return projectPresetHex.get(color as ProjectPreset) ?? MUTED
  const hex = parseHex(color)
  if (!hex) return MUTED
  return { light: regularizeHex(hex, "light"), dark: regularizeHex(hex, "dark") }
}

/** Project identity tone for card surfaces. Missing projects fall back to muted. */
export function projectColorOf(
  project?: Pick<Project, "id" | "color"> | null,
  projectId?: string | null,
): TonePair {
  if (!project && !projectId) return MUTED
  const resolved = hashedProjectColor(project, projectId)
  if (!resolved) return MUTED
  if (PROJECT_COLORS.includes(resolved as ProjectPreset) || parseHex(resolved)) return presetTone(resolved)
  return MUTED
}

export function cardColorLabel(color: unknown) {
  const safe = safeCardColor(color)
  if (!safe) return "跟随项目"
  if (isCardSwatch(safe)) return cardColorLabels.get(safe) ?? "跟随项目"
  return safe
}

// Match the project header's original color, before the surface's OKLCH adjustment.
function borderTone(color: CardColor | null, projectColor: ProjectColor | null): TonePair {
  if (isCardSwatch(color)) return swatchTone(color)
  const hex = color ?? parseHex(projectColor)
  if (hex) return { light: hex, dark: hex }
  const preset = ProjectPreset.safeParse(projectColor)
  if (!preset.success) return MUTED
  const original = `var(--color-${preset.data}-500)`
  return { light: original, dark: original }
}

export function cardSurfaceStyle(
  node: {
    cardColor?: unknown
    cardWash?: unknown
    projectId?: string | null
    borderWidth?: number
    borderColor?: CardColor | null
  },
  project?: Pick<Project, "id" | "color"> | null,
): CSSProperties {
  const projectTone = projectColorOf(project, node.projectId)
  const tone = safeCardColor(node.cardColor) ? displayTone(node.cardColor) : projectTone
  const border = node.borderWidth
    ? borderTone(safeCardColor(node.borderColor), hashedProjectColor(project, node.projectId))
    : null
  return {
    "--tone-light": tone.light,
    "--tone-dark": tone.dark,
    "--project-tone-light": projectTone.light,
    "--project-tone-dark": projectTone.dark,
    "--signal-border-width": border ? `${node.borderWidth}px` : undefined,
    "--signal-border-light": border?.light,
    "--signal-border-dark": border?.dark,
  } as CSSProperties
}

export function sameScheme(
  a: { cardColor?: unknown; cardWash?: unknown },
  b: { cardColor?: unknown; cardWash?: unknown },
) {
  return safeCardColor(a.cardColor) === safeCardColor(b.cardColor)
    && safeCardWash(a.cardWash) === safeCardWash(b.cardWash)
}
