import { useEffect, useState } from "react"
import { useMutation } from "@tanstack/react-query"
import { ChevronDown, FolderOpen, X } from "lucide-react"
import { ProjectIcon, projectCreate, type T3Engine, type HandoffPreview, type Project } from "@remy/shared"
import { useWorkbench } from "@/app/workbench-state"
import { Field, OptionSelect } from "@/components/common"
import { Alert, AlertDescription } from "@/components/reui/alert"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { api, write } from "@/lib/api"
import { cn } from "cn"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { EngineEditor } from "@/components/t3/engine-editor"
import { PROJECT_COLORS, projectColorLabels, projectBarClass, ProjectGlyph } from "@/components/project-identity"
import { ColorWheel, IconPicker } from "@/components/icon-picker"
import { DeleteProject } from "./project-archive"

export type ProjectInput = ReturnType<typeof projectCreate.parse>

export function ProjectForm({ id, project, busy, onSubmit, onValidityChange }: {
  id: string
  project?: HandoffPreview["configuration"]
  busy: boolean
  onSubmit: (data: ProjectInput) => void
  onValidityChange: (valid: boolean) => void
}) {
  const [icon, setIcon] = useState(project?.icon ?? "")
  const [iconColor, setIconColor] = useState(project?.iconColor ?? null)
  const [color, setColor] = useState<string>(project?.color ?? "")
  const [engine, setEngine] = useState<T3Engine | null>(project?.defaultT3Engine ?? null)
  const [engineValid, setEngineValid] = useState(true)
  const iconValue = icon.trim()
  const unchangedIcon = iconValue === project?.icon
  const iconOk = !iconValue || unchangedIcon || ProjectIcon.safeParse(iconValue).success
  const [kind, setKind] = useState<string>(project?.kind ?? "workstream")
  const [path, setPath] = useState(project?.localPath ?? "")
  const [t3Id, setT3Id] = useState(project?.t3ProjectId ?? "")
  function changePath(next: string) {
    if (next !== path) setT3Id("")
    setPath(next)
  }
  const picker = useMutation({
    mutationFn: () => api<{ directory: string | null }>("/projects/pick-directory", "POST", {}),
    onSuccess: ({ directory }) => { if (directory) changePath(directory) },
  })
  const valid = iconOk && engineValid && !picker.isPending
  useEffect(() => onValidityChange(valid), [onValidityChange, valid])
  return (
    <form id={id} className="flex min-w-0 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (busy || !valid) return
        onSubmit(projectCreate.parse({
          ...Object.fromEntries(new FormData(event.currentTarget)),
          icon: unchangedIcon ? undefined : iconValue || null,
          iconColor,
          color: color || null,
          defaultT3Engine: engine,
        }))
      }}>
      <Field label="项目名">
        <Input size="sm" name="name" defaultValue={project?.name} required pattern=".*\S.*" />
      </Field>
      <Field label="项目说明（可选）">
        <Textarea name="description" defaultValue={project?.description ?? ""} placeholder="项目要解决什么问题？派发时会一起发送。" />
      </Field>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-end gap-2">
          <Field label="本机目录（可选）" className="flex-1">
            <Input size="sm" name="localPath" value={path} readOnly={picker.isPending}
              placeholder="项目目录的绝对路径" onChange={(event) => changePath(event.target.value)} />
          </Field>
          {path && (
            <Button type="button" size="icon-sm" variant="ghost" disabled={busy || picker.isPending}
              aria-label="清空目录" onClick={() => changePath("")}><X /></Button>
          )}
          <Button type="button" size="sm" variant="outline" disabled={busy || picker.isPending}
            aria-live="polite" onClick={() => picker.mutate()}>
            <FolderOpen />{picker.isPending ? "选择中…" : "选择目录"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          可稍后关联。macOS 支持系统选择器，换目录会清空旧的 T3 项目 ID。
        </p>
        {picker.error && (
          <Alert variant="destructive" role="status">
            <AlertDescription>
              {picker.error.message}
              <Button type="button" size="sm" variant="outline" onClick={() => picker.mutate()}>重试</Button>
            </AlertDescription>
          </Alert>
        )}
      </div>
      <Collapsible>
        <CollapsibleTrigger render={<Button type="button" size="sm" variant="ghost" />}>
          高级设置 <ChevronDown />
        </CollapsibleTrigger>
        <CollapsibleContent keepMounted>
          <div className="flex flex-col gap-3">
            <Field label="类型">
              <OptionSelect label="类型" value={kind} onValueChange={setKind}
                options={[["workstream", "工作项目"], ["code", "代码项目"]]} />
              <input type="hidden" name="kind" value={kind} />
            </Field>
            <Field label="T3 项目 ID（须与目录一致）">
              <Input size="sm" name="t3ProjectId" value={t3Id} onChange={(event) => setT3Id(event.target.value)} />
            </Field>
            <Field label="T3 环境标识（可选）">
              <Input size="sm" name="t3EnvironmentId" defaultValue={project?.t3EnvironmentId ?? ""} />
            </Field>
          </div>
        </CollapsibleContent>
      </Collapsible>
      <div className="flex items-end gap-2">
        <IconPicker label="选择图标" icon={iconValue || null} iconColor={iconColor}
          fallback={<ProjectGlyph project={{ kind: kind === "code" ? "code" : "workstream", icon: null, iconColor: null }} />}
          onChange={(next) => { setIcon(next.icon ?? ""); setIconColor(next.iconColor) }} />
        <Field label="项目图标" className="flex-1">
          <Input size="sm" value={icon} aria-invalid={!iconOk} placeholder="默认跟随项目类型"
            onChange={(event) => { setIcon(event.target.value); setIconColor(null) }} />
        </Field>
        <Button type="button" size="sm" variant="ghost"
          onClick={() => { setIcon(""); setIconColor(null) }}>清除图标</Button>
      </div>
      {!iconOk && <p role="alert" className="text-sm text-destructive">请选择图标或输入一个 Emoji。</p>}
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">分类色</span>
        <ToggleGroup
          variant="outline"
          size="sm"
          spacing={1}
          aria-label="项目分类色"
          className="flex w-full flex-wrap"
          value={color ? [color] : []}
          onValueChange={(next) => setColor(next[0] ?? "")}
        >
          {PROJECT_COLORS.map((tone) => (
            <ToggleGroupItem key={tone} value={tone} aria-label={projectColorLabels[tone]} title={projectColorLabels[tone]}>
              <span className={cn("size-3 rounded-full", projectBarClass[tone])} />
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="flex items-center gap-2">
          <ColorWheel label="自选项目颜色" value={color} onChange={setColor} />
          <Button type="button" size="sm" variant="ghost" onClick={() => setColor("")}>恢复默认</Button>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">默认 T3 主控</span>
        <EngineEditor
          value={engine}
          onChange={setEngine}
          onValidityChange={setEngineValid}
          allowInherit
          disabled={busy}
        />
      </div>
    </form>
  )
}

export function ProjectDialog({ project, onClosed }: { project?: Project; onClosed: () => void }) {
  const { view, switchSpace, setBoardFilter } = useWorkbench()
  const [open, setOpen] = useState(true)
  const [valid, setValid] = useState(true)
  const save = useMutation({
    mutationFn: (data: ProjectInput) => write<Project>(
      project ? "/projects/" + project.id : "/projects", project ? "PATCH" : "POST", data,
    ),
    onSuccess: (saved) => {
      setOpen(false)
      if (!project) {
        if (view === "board") setBoardFilter(saved.id)
        else switchSpace(saved.id)
      }
    },
  })
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!save.isPending) setOpen(next) }}
      onOpenChangeComplete={(shown) => { if (!shown) onClosed() }}>
      <DialogContent size="lg" showCloseButton={!save.isPending}>
        <DialogHeader>
          <DialogTitle>{project ? "编辑项目" : "新建项目"}</DialogTitle>
          <DialogDescription>只需填写项目名。说明和目录可在派发前补齐。</DialogDescription>
        </DialogHeader>
        <div className="-mx-1 min-h-0 overflow-y-auto overscroll-contain p-1">
          <ProjectForm id="project-settings" project={project} busy={save.isPending} onSubmit={save.mutate} onValidityChange={setValid} />
        </div>
        {save.error && <Alert variant="destructive" role="status"><AlertDescription>{save.error.message}</AlertDescription></Alert>}
        <DialogFooter>
          {project && <DeleteProject project={project} disabled={save.isPending} onDeleted={() => setOpen(false)} />}
          <Button type="button" size="sm" variant="outline" disabled={save.isPending} onClick={() => setOpen(false)}>取消</Button>
          <Button type="submit" size="sm" form="project-settings" disabled={save.isPending || !valid}>
            {save.isPending ? "保存中…" : save.error ? "重试保存" : "保存项目"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
