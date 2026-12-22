import {
  BookOpen, Bookmark, Box, Briefcase, Bug, Calendar, Check, CircleDashed, Clock,
  Code2, Database, Flag, Flame, Folder, Heart, Lightbulb, List, MessageCircle,
  Palette, Pen, Rocket, Star, Target, Terminal, Zap,
  Bell, Pin, Tag, Link, FileText, ClipboardList, Notebook, Search,
  Brain, Puzzle, Layers, ChartColumn, Compass, Map as MapIcon, Globe, Users,
  Camera, Image, Music, Video, Mic, Coffee, Leaf, Sun,
} from "lucide-react"
import { ProjectPreset, type ProjectColor, type Project, type IconName } from "@remy/shared"
import { cn } from "cn"

export const PROJECT_COLORS = ProjectPreset.options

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

const glyphs = new Map<IconName, typeof Star>([
  ["star", Star], ["heart", Heart], ["flag", Flag], ["bookmark", Bookmark],
  ["target", Target], ["zap", Zap], ["flame", Flame], ["rocket", Rocket],
  ["lightbulb", Lightbulb], ["palette", Palette], ["pen", Pen], ["book", BookOpen],
  ["message", MessageCircle], ["calendar", Calendar], ["clock", Clock], ["list", List],
  ["code", Code2], ["bug", Bug], ["terminal", Terminal], ["database", Database],
  ["box", Box], ["folder", Folder], ["briefcase", Briefcase], ["check", Check],
  ["bell", Bell], ["pin", Pin], ["tag", Tag], ["link", Link],
  ["file", FileText], ["clipboard", ClipboardList], ["notebook", Notebook], ["search", Search],
  ["brain", Brain], ["puzzle", Puzzle], ["layers", Layers], ["chart", ChartColumn],
  ["compass", Compass], ["map", MapIcon], ["globe", Globe], ["users", Users],
  ["camera", Camera], ["image", Image], ["music", Music], ["video", Video],
  ["mic", Mic], ["coffee", Coffee], ["leaf", Leaf], ["sun", Sun],
])

export function CustomGlyph({ icon, color, className }: {
  icon: string
  color: ProjectColor | null
  className?: string
}) {
  const Glyph = glyphs.get(icon as IconName)
  const classNames = cn("inline-flex size-4 shrink-0 items-center justify-center text-sm leading-none", className)
  if (!Glyph) return <span className={classNames} aria-hidden>{icon}</span>
  const tone = color && !color.startsWith("#") ? `var(--color-${color}-500)` : color ?? undefined
  return <Glyph className={classNames} style={{ color: tone }} aria-hidden />
}

export function projectColorOf(
  project?: Pick<Project, "id" | "color"> | null,
  projectId?: string | null,
): ProjectColor | null {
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
  project?: Pick<Project, "icon" | "iconColor" | "kind"> | null
  className?: string
}) {
  if (project?.icon)
    return <CustomGlyph icon={project.icon} color={project.iconColor} className={className} />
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
  project?: Pick<Project, "id" | "name" | "icon" | "iconColor" | "color" | "kind"> | null
  name?: string | null
  className?: string
}) {
  const label = project?.name ?? name ?? "无项目"
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)} title={label}>
      <ProjectGlyph project={project} />
      <span className="project-label truncate text-xs text-muted-foreground">{label}</span>
    </span>
  )
}
