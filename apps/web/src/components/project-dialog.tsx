import { useState } from "react"
import { ProjectIcon, projectCreate, projectPatch, type Project, type T3Engine } from "@remy/shared"
import { act, write } from "@/lib/api"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Field, OptionSelect } from "@/components/common"
import { EngineEditor } from "@/components/t3/engine-editor"
import { PROJECT_COLORS, projectColorLabels, projectSwatchClass } from "@/components/project-identity"
import { useWorkbench } from "@/app/workbench-state"
import { cn } from "cn"

const EMOJI_CHOICES = ["✍️", "🔎", "🍳", "📌", "⚡", "🎯", "🧪", "🗂️"]

export function ProjectDialog() {
  const { projectDialog } = useWorkbench()
  if (!projectDialog) return null
  return <ProjectForm key={projectDialog.project?.id ?? "new"} existing={projectDialog.project} />
}

function ProjectForm({ existing }: { existing?: Project }) {
  const wb = useWorkbench()
  const [open, setOpen] = useState(true)
  const [name, setName] = useState(existing?.name ?? "")
  const [kind, setKind] = useState(existing?.kind ?? "workstream")
  const [localPath, setLocalPath] = useState(existing?.localPath ?? "")
  const [t3ProjectId, setT3ProjectId] = useState(existing?.t3ProjectId ?? "")
  const [t3EnvironmentId, setT3EnvironmentId] = useState(existing?.t3EnvironmentId ?? "")
  const [icon, setIcon] = useState(existing?.icon ?? "")
  const [color, setColor] = useState<string>(existing?.color ?? "")
  const [engine, setEngine] = useState<T3Engine | null>(existing?.defaultT3Engine ?? null)
  const [engineValid, setEngineValid] = useState(true)
  const [busy, setBusy] = useState(false)

  const iconValue = icon.trim()
  const iconOk = !iconValue || ProjectIcon.safeParse(iconValue).success
  const canSave = !!name.trim() && iconOk && engineValid && !busy

  const save = () =>
    act(async () => {
      setBusy(true)
      try {
        const payload = {
          name: name.trim(),
          kind,
          localPath: localPath.trim() || null,
          t3ProjectId: t3ProjectId.trim() || null,
          t3EnvironmentId: t3EnvironmentId.trim() || null,
          icon: iconValue || null,
          color: color || null,
          defaultT3Engine: engine,
        }
        const parsed = existing ? projectPatch.parse(payload) : projectCreate.parse(payload)
        const project = await write<Project>(
          "/projects" + (existing ? "/" + existing.id : ""),
          existing ? "PATCH" : "POST",
          parsed,
        )
        setOpen(false)
        wb.switchSpace(project.id)
      } finally {
        setBusy(false)
      }
    })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!busy) setOpen(next) }}
      onOpenChangeComplete={(shown) => { if (!shown) wb.closeProjectDialog() }}
    >
      <DialogContent size="lg" className="gap-3">
        <DialogHeader>
          <DialogTitle>{existing ? "编辑项目" : "新建项目"}</DialogTitle>
          <DialogDescription>设置项目标识、分类色和默认 T3 主控。</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
          <Field label="项目名">
            <Input size="sm" value={name} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field label="类型">
            <OptionSelect
              label="类型"
              size="sm"
              className="w-full"
              value={kind}
              options={[["workstream", "工作项目"], ["code", "代码项目"]]}
              onValueChange={(value) => setKind(value as "workstream" | "code")}
            />
          </Field>
          <Field label="项目图标">
            <Input
              size="sm"
              value={icon}
              aria-invalid={!iconOk}
              placeholder="一个 Emoji"
              onChange={(event) => setIcon(event.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-1">
            {EMOJI_CHOICES.map((emoji) => (
              <Button key={emoji} type="button" size="sm" variant={icon === emoji ? "default" : "outline"} onClick={() => setIcon(emoji)}>
                {emoji}
              </Button>
            ))}
            <Button type="button" size="sm" variant="ghost" onClick={() => setIcon("")}>清除图标</Button>
          </div>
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
                  <span className={cn("size-3 rounded-full", projectSwatchClass[tone])} />
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <Button type="button" size="sm" variant="ghost" className="self-start" onClick={() => setColor("")}>
              恢复默认
            </Button>
          </div>
          <Field label="本机目录">
            <Input size="sm" value={localPath} onChange={(event) => setLocalPath(event.target.value)} placeholder="Git 项目绝对路径" />
          </Field>
          <Field label="T3 项目标识">
            <Input size="sm" value={t3ProjectId} onChange={(event) => setT3ProjectId(event.target.value)} />
          </Field>
          <Field label="T3 环境标识">
            <Input size="sm" value={t3EnvironmentId} onChange={(event) => setT3EnvironmentId(event.target.value)} />
          </Field>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">默认 T3 主控</span>
            <EngineEditor
              key={existing?.id ?? "new"}
              value={engine}
              onChange={setEngine}
              onValidityChange={setEngineValid}
              allowInherit
            />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
            取消
          </Button>
          <Button type="button" size="sm" disabled={!canSave} onClick={() => void save()}>
            {existing ? "保存项目" : "创建项目"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
