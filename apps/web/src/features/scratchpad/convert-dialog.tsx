import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { motion, useReducedMotion } from "motion/react"
import { SPRING } from "@/app/motion"
import { Check, Wand2 } from "lucide-react"
import { toast } from "sonner"
import {
  detectStrategy,
  kindNames,
  splitDraft,
  type CanvasImage,
  type ConvertResult,
  type MdDraft,
  type SplitStrategy,
} from "@remy/shared"
import { ApiFailure, api, refresh } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, OptionSelect, type Option } from "@/components/common"
import { useWorkbench } from "@/app/workbench-state"
import { kindIcons, kindTones } from "@/components/node-meta"
import { ReferenceImages } from "@/features/inspector/reference-images"
import { WorkspacePicker } from "@/features/dock/workspace-picker"
import { useCanvas } from "@/lib/use-canvas"
import { useScratchpad } from "./use-scratchpad"
import { ConvertPreview, type PreviewItem } from "./convert-preview"

const descriptions = {
  idea: "记录一个待探索的问题",
  proposal: "提出可讨论的做法",
  requirement: "定义目标与交付内容",
  task: "跟进具体的执行工作",
}
type Kind = keyof typeof descriptions
type Shape = "single" | "split" | "batch"
const strategyLabels: Record<SplitStrategy, string> = {
  headings: "按二级标题",
  checklist: "按清单",
  bullets: "按列表项",
}
type Source = Pick<MdDraft, "title" | "bodyMd" | "revision"> & { pending: boolean }

function preview(source: Source, shape: Shape, strategy: SplitStrategy): PreviewItem[] {
  const rows = shape === "single" ? [source] : splitDraft(source.bodyMd, strategy)
  return rows.map(({ title, bodyMd }) => ({
    title,
    bodyMd,
    source: title,
    sourceBody: bodyMd,
    include: true,
  }))
}

function Segmented<T extends string>({
  label,
  value,
  options,
  change,
}: {
  label: string
  value: T
  options: [T, string][]
  change: (v: T) => void
}) {
  const id = useId()
  return (
    <ToggleGroup
      aria-label={label}
      value={[value]}
      size="sm"
      className="w-full bg-muted p-0.5"
      onValueChange={(v) => {
        if (v[0]) change(v[0] as T)
      }}
    >
      {options.map(([v, text]) => (
        <ToggleGroupItem key={v} value={v} className="relative isolate flex-1">
          {value === v && (
            <motion.span
              layoutId={id}
              transition={SPRING}
              className="absolute inset-0 -z-10 rounded-md bg-card shadow-xs"
            />
          )}
          {text}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

export function ConvertDialog() {
  const wb = useWorkbench()
  const store = useScratchpad()
  const [last, setLast] = useState<string | null>(null)
  const id = wb.convertId ?? last
  if (wb.convertId && wb.convertId !== last) setLast(wb.convertId)
  const draft = id ? store.server.get(id) : undefined
  const { convertId, setConvertId } = wb
  useEffect(() => {
    if (convertId && !draft) setConvertId((current) => current === convertId ? null : current)
  }, [convertId, draft, setConvertId])
  if (!draft) return null
  return (
    <ConvertForm
      key={draft.id}
      draft={draft}
      open={wb.convertId === id}
      closed={() => setLast((previous) => (previous === id ? null : previous))}
    />
  )
}

function ConvertForm({
  draft,
  open,
  closed,
}: {
  draft: MdDraft
  open: boolean
  closed: () => void
}) {
  const wb = useWorkbench()
  const store = useScratchpad()
  const reduced = useReducedMotion()
  const radioName = useId()
  const [source, setSource] = useState<Source>(() => ({
    ...draft,
    ...store.view(draft.id),
    pending: store.state(draft.id) !== "saved",
  }))
  const [kind, setKind] = useState<Kind>("proposal")
  const detected = useMemo(() => detectStrategy(source.bodyMd), [source.bodyMd])
  const [shape, setShape] = useState<Shape>(detected ? "split" : "single")
  const [strategy, setStrategy] = useState<SplitStrategy>(detected ?? "headings")
  const [items, setItems] = useState(() => preview(source, shape, strategy))
  const [projectId, setProjectId] = useState(draft.projectId ?? wb.space)
  const [images, setImages] = useState<CanvasImage[]>([])
  const [parentId, setParentId] = useState("")
  const [wrap, setWrap] = useState(false)
  const [locate, setLocate] = useState(true)
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState<MdDraft | null>(null)
  const [reviewNotice, setReviewNotice] = useState("")
  const request = useRef(0)
  useLayoutEffect(() => {
    setBusy(false)
    return () => {
      ++request.current
    }
  }, [open, wb.space, wb.view])
  const counts = useMemo(
    () =>
      (Object.keys(strategyLabels) as SplitStrategy[]).map((s): Option => [
        s,
        strategyLabels[s] + " · " + splitDraft(source.bodyMd, s).length + " 条",
      ]),
    [source.bodyMd],
  )
  function split(nextShape: Shape, nextStrategy: SplitStrategy) {
    setImages([])
    setShape(nextShape)
    setStrategy(nextStrategy)
    setItems(preview(source, nextShape, nextStrategy))
    setReviewNotice("")
  }
  const pid = projectId === "none" ? null : projectId
  const canvas = useCanvas(projectId, {
    enabled: open && kind === "task",
  })
  const requirements: Option[] = [
    ["", "不挂到需求"],
    ...(canvas.data?.nodes ?? [])
      .filter((n) => n.nodeKind === "requirement" && n.status === "open")
      .map((n): Option => [n.id, n.title]),
  ]
  const tree = kind === "requirement" && shape === "split"
  const batch = kind === "requirement" && shape === "batch"
  const included = items.filter((i) => i.include)
  const result = tree
    ? `1 个需求和 ${included.length} 个子 Task`
    : `${included.length} 个${kindNames[kind]}`
  const error = !included.length
    ? "请至少选择一个有效条目，或改用整篇转换。"
    : included.length > 50
      ? "一次最多转换 50 条，请减少勾选。"
      : included.some((i) => !i.title.trim())
        ? "请补全已选条目的标题。"
        : ""

  function review(current: MdDraft) {
    const next = { ...current, pending: false }
    const fresh = preview(next, shape, strategy)
    const oldPool = items.map((old) => ({ old, used: false }))
    const matched = new Array<PreviewItem | null>(fresh.length).fill(null)

    const pairKey = (s: string, b: string) => s + "\0" + b
    const oldPairCounts = new Map<string, number>()
    const freshPairCounts = new Map<string, number>()
    for (const { old } of oldPool) {
      const k = pairKey(old.source, old.sourceBody)
      oldPairCounts.set(k, (oldPairCounts.get(k) ?? 0) + 1)
    }
    for (const item of fresh) {
      const k = pairKey(item.source, item.sourceBody)
      freshPairCounts.set(k, (freshPairCounts.get(k) ?? 0) + 1)
    }
    fresh.forEach((item, idx) => {
      const k = pairKey(item.source, item.sourceBody)
      if (oldPairCounts.get(k) === 1 && freshPairCounts.get(k) === 1) {
        const entry = oldPool.find((e) => !e.used && pairKey(e.old.source, e.old.sourceBody) === k)
        if (entry) {
          entry.used = true
          matched[idx] = { ...item, title: entry.old.title, include: entry.old.include, images: entry.old.images }
        }
      }
    })

    const oldTitleCounts = new Map<string, number>()
    const freshTitleCounts = new Map<string, number>()
    for (const e of oldPool) {
      if (!e.used) oldTitleCounts.set(e.old.source, (oldTitleCounts.get(e.old.source) ?? 0) + 1)
    }
    fresh.forEach((item, idx) => {
      if (!matched[idx]) {
        freshTitleCounts.set(item.source, (freshTitleCounts.get(item.source) ?? 0) + 1)
      }
    })

    let ambiguous = false
    const merged = fresh.map((item, idx) => {
      if (matched[idx]) return matched[idx]!
      const oldCount = oldTitleCounts.get(item.source) ?? 0
      const freshCount = freshTitleCounts.get(item.source) ?? 0
      if (oldCount === 1 && freshCount === 1) {
        const entry = oldPool.find((e) => !e.used && e.old.source === item.source)
        if (entry) {
          entry.used = true
          return { ...item, title: entry.old.title, include: entry.old.include, images: entry.old.images }
        }
      }
      if (oldCount > 0 && (oldCount > 1 || freshCount > 1)) ambiguous = true
      return item
    })

    setItems(merged)
    setSource(next)
    setConflict(null)
    setReviewNotice(
      ambiguous ? "存在同名条目变动且无法唯一对应，已还原最新内容，请核对后再提交。" : "",
    )
  }

  const converted = draft.status === "converted"
  const [unconfirmed, setUnconfirmed] = useState(false)

  async function submit() {
    if (busy || error || conflict || converted) return
    const token = ++request.current
    const current = () => request.current === token
    setBusy(true)
    try {
      // When the POST and its receipt were both lost, read the result before allowing a retry.
      if (unconfirmed) {
        const latest = await api<MdDraft>("/drafts/" + draft.id)
        if (!current()) return
        store.replace(latest)
        setUnconfirmed(false)
        if (latest.status === "converted") await refresh()
        else if (latest.revision !== source.revision) setConflict(latest)
        return
      }
      await store.flush(draft.id)
      if (!current()) return
      if (store.state(draft.id) !== "saved") throw Error("草稿尚未同步，请先在草稿簿核对并保存。")
      const saved = store.server.get(draft.id)!
      if (saved.status === "converted") return
      // A pending local save may acknowledge the same preview at the next revision.
      const revisionMatches =
        saved.revision === source.revision ||
        (source.pending && saved.revision === source.revision + 1)
      if (!revisionMatches || saved.title !== source.title || saved.bodyMd !== source.bodyMd) {
        setConflict(saved)
        return
      }
      const res = await api<ConvertResult>("/drafts/" + draft.id + "/convert", "POST", {
        expectedRevision: saved.revision,
        projectId: pid,
        nodeKind: kind,
        mode: tree ? "tree" : shape === "single" ? "single" : "batch",
        title: tree ? source.title : shape === "single" ? included[0].title.trim() : undefined,
        imageIds: kind === "requirement" && !batch && images.length ? images.map((image) => image.id) : undefined,
        items: included.map((item) => ({
          title: item.title.trim(),
          bodyMd: item.bodyMd,
          imageIds: batch ? item.images?.map((image) => image.id) : undefined,
        })),
        parentRequirementId: kind === "task" && parentId ? parentId : undefined,
        wrapInFrame: wrap,
        after: "mark_converted",
      }).catch(async (error) => {
        if (error instanceof ApiFailure && error.status < 500) throw error
        if (current()) setUnconfirmed(true)
        const latest = await api<MdDraft>("/drafts/" + draft.id)
        if (current()) setUnconfirmed(false)
        if (latest.status !== "converted" || latest.revision <= saved.revision) throw error
        return { draft: latest, created: [], frameId: null } satisfies ConvertResult
      })
      try {
        await store.finishConversion(res.draft, saved)
      } catch {
        if (current()) {
          wb.setConvertId((id) => id === draft.id ? null : id)
          toast.error("节点已生成，新建空白稿失败，可在草稿簿重试")
        }
        await refresh()
        return
      }
      await refresh()
      if (!current()) return
      const target = res.frameId ?? res.created[0]?.id
      const task = res.created.find((n) => n.nodeKind === "task")
      wb.setConvertId((id) => id === draft.id ? null : id)
      toast.success(res.created.length ? `已创建 ${res.created.length} 个节点` : "草稿已转换", {
        description: res.frameId ? "已收进「MD · " + source.title + "」矩形框" : undefined,
        action: task
          ? {
              label: "去后厨看板",
              onClick: () =>
                wb.openInKitchen({
                  taskId: task.id,
                  projectId: pid,
                  requirementId:
                    parentId || res.created.find((n) => n.nodeKind === "requirement")?.id || null,
                }),
            }
          : target
            ? { label: "定位", onClick: () => wb.locateOnCanvas({ id: target, projectId: pid }) }
            : undefined,
      })
      if (locate && target) {
        wb.locateOnCanvas({ id: target, projectId: pid })
        wb.nodesCreated(res.created, pid ?? "none")
      } else wb.nodesCreated(res.created)
    } catch (e) {
      if (!current()) return
      if (e instanceof ApiFailure && e.code === "revision_conflict") {
        const latest = e.details as MdDraft
        store.replace(latest)
        setConflict(latest)
      } else toast.error(e instanceof Error ? e.message : "转换失败，请重试")
    } finally {
      if (current()) setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) wb.setConvertId((id) => id === draft.id ? null : id)
      }}
      onOpenChangeComplete={(v) => {
        if (!v && !open) closed()
      }}
    >
      <DialogContent size="lg" className="h-[calc(100vh-200px)] min-h-[min(360px,calc(100dvh-2rem))] gap-3">
        <DialogHeader className="shrink-0 flex-row items-center gap-3">
          <span className="grid size-10 place-items-center rounded-xl bg-brand/10 text-brand">
            <Wand2 className="size-5" />
          </span>
          <div className="min-w-0 pr-6">
            <DialogTitle>转换为节点</DialogTitle>
            <DialogDescription className="truncate text-[13px]">
              草稿 · {source.title}
            </DialogDescription>
          </div>
        </DialogHeader>
        <div className="convert-body -mx-1 flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain p-1 [scrollbar-gutter:stable]">
          <fieldset className="shrink-0">
            <legend className="mb-1 text-sm font-semibold">1 选择类型</legend>
            <div role="radiogroup" aria-label="目标类型" className="grid grid-cols-2 gap-1.5">
              {(Object.keys(descriptions) as Kind[]).map((k) => {
                const Icon = kindIcons[k]
                return (
                  <label
                    key={k}
                    className="convert-kind relative flex cursor-pointer items-center gap-2 rounded-lg border p-2"
                  >
                    <input
                      type="radio"
                      className="absolute inset-0 z-10 size-full cursor-pointer opacity-0"
                      name={radioName}
                      aria-label={kindNames[k]}
                      checked={kind === k}
                      onChange={() => {
                        if (shape === "batch") setShape("split")
                        setKind(k)
                        if (k !== "task") setParentId("")
                      }}
                    />
                    <span
                      className={
                        "grid size-8 shrink-0 place-items-center rounded-lg bg-current/10 " +
                        kindTones[k]
                      }
                    >
                      <Icon className="size-4" />
                    </span>
                    <span className="min-w-0">
                      <strong className="block text-sm">{kindNames[k]}</strong>
                      <span className="block truncate text-xs text-muted-foreground">
                        {descriptions[k]}
                      </span>
                    </span>
                    {kind === k && (
                      <motion.span
                        aria-hidden
                        initial={{ scale: reduced ? 1 : 0.6 }}
                        animate={{ scale: 1 }}
                        transition={SPRING}
                        className="absolute top-1 right-1 grid size-4 place-items-center rounded-full bg-brand text-primary-foreground"
                      >
                        <Check className="size-3" />
                      </motion.span>
                    )}
                  </label>
                )
              })}
            </div>
          </fieldset>
          <fieldset className="shrink-0">
            <legend className="mb-1 text-sm font-semibold">2 拆分方式</legend>
            <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
              <Segmented
                label="转换方式"
                value={shape}
                change={(v) => split(v, strategy)}
                options={kind === "requirement" ? [
                  ["single", "整篇转换"],
                  ["split", "需求 + 子 Task"],
                  ["batch", "多条需求"],
                ] : [["single", "整篇转换"], ["split", "按结构拆分"]]}
              />
              <OptionSelect
                label="拆分策略"
                disabled={shape === "single"}
                value={strategy}
                options={counts}
                onValueChange={(v) => split(shape, v as SplitStrategy)}
              />
            </div>
          </fieldset>
          <fieldset className="shrink-0">
            <legend className="mb-1 text-sm font-semibold">3 归属</legend>
            <div className="grid grid-cols-2 gap-2">
              <Field label="工作空间">
                <WorkspacePicker
                  label="转换目标工作空间"
                  projects={wb.projects}
                  value={projectId}
                  onValueChange={(v) => {
                    if (v === projectId) return
                    setImages([])
                    setItems((old) => old.map((item) => ({ ...item, images: undefined })))
                    setProjectId(v)
                    setParentId("")
                  }}
                  className="w-full"
                />
              </Field>
              <Field label="父需求">
                <OptionSelect
                  label="挂到需求"
                  disabled={kind !== "task"}
                  value={parentId}
                  options={requirements}
                  onValueChange={setParentId}
                  className="w-full"
                />
              </Field>
            </div>
          </fieldset>
          {kind === "requirement" && !batch && (
            <div className="flex min-w-0 shrink-0 flex-col gap-1">
              {tree && <span className="text-xs text-muted-foreground">参考图仅关联父需求</span>}
              <ReferenceImages space={projectId} images={images} change={setImages} body={source.bodyMd} disabled={busy} />
            </div>
          )}
          <ConvertPreview
            imageSpace={batch ? projectId : undefined}
            busy={busy}
            label={result}
            items={items}
            setItems={setItems}
            error={error}
            parentTitle={tree ? source.title : undefined}
          />
          {converted && (
            <div role="alert" className="shrink-0 text-sm">
              {conflict ? "另一处已转换此草稿。" : "此草稿已转换。"}当前预览已保留。
            </div>
          )}
          {unconfirmed && !converted && (
            <div role="status" className="shrink-0 text-sm">转换结果尚未确认，请在联网后核对。</div>
          )}
          {conflict && !converted && (
            <div role="alert" className="flex shrink-0 flex-wrap items-center gap-1 text-xs">
              草稿版本已变化，请核对预览。
              <Button type="button" size="xs" variant="outline" onClick={() => review(conflict)}>
                载入最新版本
              </Button>
            </div>
          )}
          {!conflict && reviewNotice && (
            <div role="status" className="shrink-0 text-xs text-warning-foreground">
              {reviewNotice}
            </div>
          )}
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-xs">
              <Checkbox checked={wrap} onCheckedChange={setWrap} />
              多项收进矩形框
            </label>
            <label className="flex items-center gap-1 text-xs">
              <Checkbox checked={locate} onCheckedChange={setLocate} />
              完成后定位
            </label>
          </div>
        </div>
        <DialogFooter className="shrink-0 flex-col items-stretch gap-2 sm:flex-row sm:items-center">
          <span className="text-xs text-muted-foreground sm:mr-auto">
            仅生成勾选条目，整篇草稿随后清空
          </span>
          <div className="flex shrink-0 items-center justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => wb.setConvertId((id) => id === draft.id ? null : id)}>
              取消
            </Button>
            <Button
              type="button"
              className="remy-key-btn"
              disabled={!!error || !!conflict || busy || converted}
              onClick={() => void submit()}
            >
              {unconfirmed ? "核对转换结果" : "生成 " + result}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
