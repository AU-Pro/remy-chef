import { Briefcase, CircleDashed, Code2, FolderPlus } from "lucide-react"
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

const createProject = "__create_project"

export function WorkspacePicker({
  projects,
  value,
  onValueChange,
  onCreate,
  label = "切换工作空间",
  className,
  includeAll,
  size = "sm",
}: {
  projects: Project[]
  value: string
  onValueChange: (id: string) => void
  onCreate?: () => void
  label?: string
  className?: string
  size?: "sm" | "default"
  includeAll?: boolean
}) {
  const items = [
    ...(includeAll ? [{ value: "all", label: "全部项目" }] : []),
    ...(onCreate ? [{ value: createProject, label: "新建项目" }] : []),
    { value: "none", label: "无项目" },
    ...projects.map((p) => ({ value: p.id, label: p.name })),
  ]
  return (
    <Select
      items={items}
      value={value}
      onValueChange={(v) => {
        if (onCreate && v === createProject) onCreate()
        else if (typeof v === "string") onValueChange(v)
      }}
    >
      <SelectTrigger
        size={size}
        aria-label={label}
        className={cn("min-w-0", className)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className={includeAll ? "[--select-min-width:13rem]" : undefined}>
        <SelectGroup>
          {includeAll && <SelectItem value="all">全部项目</SelectItem>}
          {onCreate && (
            <SelectItem value={createProject} icon={<IconTile size="xs" variant="outline"><FolderPlus aria-hidden /></IconTile>}>
              新建项目
            </SelectItem>
          )}
          <SelectItem value="none" icon={<ProjectGlyph />}>
            无项目
          </SelectItem>
        </SelectGroup>
        {projects.length > 0 && (
          <>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel>项目</SelectLabel>
              {projects.map((p) => (
                <SelectItem key={p.id} value={p.id} icon={<ProjectGlyph project={p} />}>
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
