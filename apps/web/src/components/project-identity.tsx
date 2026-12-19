import { Briefcase, CircleDashed, Code2 } from "lucide-react"
import { ProjectColor, type Project } from "@remy/shared"
import { cn } from "cn"

export const PROJECT_COLORS = ProjectColor.options

export const projectColorLabels: Record<(typeof PROJECT_COLORS)[number], string> = {
  slate: "岩灰",
  blue: "蓝色",
  cyan: "青色",
  teal: "青绿",
  emerald: "翠绿",
  amber: "琥珀",
  orange: "橙色",
  rose: "玫瑰",
  violet: "紫色",
  pink: "粉色",
}

/** Categorical identity bars; each tone keeps a dark pair. */
export const projectBarClass: Record<(typeof PROJECT_COLORS)[number], string> = {
  slate: "bg-slate-500 dark:bg-slate-400",
  blue: "bg-blue-500 dark:bg-blue-400",
  cyan: "bg-cyan-500 dark:bg-cyan-400",
  teal: "bg-teal-500 dark:bg-teal-400",
  emerald: "bg-emerald-500 dark:bg-emerald-400",
  amber: "bg-amber-500 dark:bg-amber-400",
  orange: "bg-orange-500 dark:bg-orange-400",
  rose: "bg-rose-500 dark:bg-rose-400",
  violet: "bg-violet-500 dark:bg-violet-400",
  pink: "bg-pink-500 dark:bg-pink-400",
}

export const projectSwatchClass: Record<(typeof PROJECT_COLORS)[number], string> = {
  slate: "bg-slate-500 dark:bg-slate-400",
  blue: "bg-blue-500 dark:bg-blue-400",
  cyan: "bg-cyan-500 dark:bg-cyan-400",
  teal: "bg-teal-500 dark:bg-teal-400",
  emerald: "bg-emerald-500 dark:bg-emerald-400",
  amber: "bg-amber-500 dark:bg-amber-400",
  orange: "bg-orange-500 dark:bg-orange-400",
  rose: "bg-rose-500 dark:bg-rose-400",
  violet: "bg-violet-500 dark:bg-violet-400",
  pink: "bg-pink-500 dark:bg-pink-400",
}

export function projectColorOf(
  project?: Pick<Project, "id" | "color"> | null,
  projectId?: string | null,
): (typeof PROJECT_COLORS)[number] | null {
  if (project?.color) return project.color
  const id = project?.id ?? projectId
  if (!id) return null
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return PROJECT_COLORS[hash % PROJECT_COLORS.length]
}

export function ProjectGlyph({
  project,
  className,
}: {
  project?: Pick<Project, "icon" | "kind"> | null
  className?: string
}) {
  if (project?.icon)
    return (
      <span className={cn("inline-flex size-4 shrink-0 items-center justify-center text-sm leading-none", className)} aria-hidden>
        {project.icon}
      </span>
    )
  if (!project)
    return <CircleDashed className={cn("size-4 shrink-0 text-muted-foreground", className)} aria-hidden />
  const Icon = project.kind === "code" ? Code2 : Briefcase
  return <Icon className={cn("size-4 shrink-0 text-muted-foreground", className)} aria-hidden />
}

export function ProjectIdentity({
  project,
  name,
  className,
}: {
  project?: Pick<Project, "id" | "name" | "icon" | "color" | "kind"> | null
  name?: string | null
  className?: string
}) {
  const label = project?.name ?? name ?? "无项目"
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)} title={label}>
      <ProjectGlyph project={project} />
      <span className="truncate text-xs text-muted-foreground">{label}</span>
    </span>
  )
}
