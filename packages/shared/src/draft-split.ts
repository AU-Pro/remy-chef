export type SplitStrategy = "headings" | "checklist" | "bullets"

const markers: Record<SplitStrategy, RegExp> = {
  headings: /^## (.*)$/,
  checklist: /^- \[[ xX]\] (.*)$/,
  bullets: /^(?:[-*]|\d+\.) (.*)$/,
}

export function splitDraft(
  md: string,
  strategy: SplitStrategy,
): { title: string; bodyMd: string }[] {
  const items: { title: string; lines: string[] }[] = []
  let current: (typeof items)[number] | undefined

  for (const line of md.split(/\r\n?|\n/)) {
    const match = markers[strategy].exec(line)
    if (match) {
      const title = Array.from(match[1].trim()).slice(0, 120).join("")
      current = title ? { title, lines: [] } : undefined
      if (current) items.push(current)
    } else if (current) {
      if (strategy === "headings") current.lines.push(line)
      else if (strategy === "checklist") {
        if (!line.trim() || /^[ \t]/.test(line)) current.lines.push(line)
        else current = undefined
      }
    }
  }

  return items.map(({ title, lines }) => ({
    title,
    bodyMd: lines.join("\n").trim(),
  }))
}

export function detectStrategy(md: string): SplitStrategy | null {
  const strategies = ["headings", "checklist", "bullets"] as const
  return (
    strategies.find((strategy) => splitDraft(md, strategy).length >= 2) ?? null
  )
}
