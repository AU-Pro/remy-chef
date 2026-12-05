import { Briefcase, CircleDashed, Code2 } from "lucide-react"
import { cn } from "cn"
import type { Project } from "@remy/shared"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { IconTile } from "@/components/reui/icon-tile"

export function ProjectGlyph({ project }: { project?: Project }) {
  if (!project)
    return (
      <IconTile size="xs" variant="outline" className="text-muted-foreground">
        <CircleDashed />
      </IconTile>
    )
  return project.kind === "code" ? (
    <IconTile
      size="xs"
      variant="soft"
      className="text-sky-600 dark:text-sky-400"
    >
      <Code2 />
    </IconTile>
  ) : (
    <IconTile size="xs" variant="soft">
      <Briefcase />
    </IconTile>
  )
}

export function WorkspacePicker({
  projects,
  value,
  onValueChange,
  label = "切换工作空间",
  className,
  includeAll,
}: {
  projects: Project[]
  value: string
  onValueChange: (id: string) => void
  label?: string
  className?: string
  includeAll?: boolean
}) {
  const items = [
    ...(includeAll ? [{ value: "all", label: "全部项目" }] : []),
    { value: "none", label: "无项目" },
    ...projects.map((p) => ({ value: p.id, label: p.name })),
  ]
  return (
    <Select
      items={items}
      value={value}
      onValueChange={(v) => {
        if (typeof v === "string") onValueChange(v)
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label={label}
        className={cn("min-w-0", className)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {includeAll && <SelectItem value="all">全部项目</SelectItem>}
          <SelectItem value="none">
            <ProjectGlyph />
            无项目
          </SelectItem>
        </SelectGroup>
        {projects.length > 0 && (
          <>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel>项目</SelectLabel>
              {projects.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  <ProjectGlyph project={p} />
                  {p.name}
                </SelectItem>
              ))}
            </SelectGroup>
          </>
        )}
      </SelectContent>
    </Select>
  )
}
