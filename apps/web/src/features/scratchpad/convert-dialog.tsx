import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { Wand2 } from "lucide-react"
import {
  detectStrategy,
  kindNames,
  splitDraft,
  type Canvas,
  type ConvertResult,
  type SplitStrategy,
} from "@remy/shared"
import { act, api, refresh, useResource } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Frame, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { Field, OptionSelect, type Option } from "@/components/common"
import { useWorkbench } from "@/app/workbench-state"
import { KindTile, summary } from "@/components/node-meta"
import { WorkspacePicker } from "@/features/dock/workspace-picker"
import { replaceDraft } from "./draft-actions"
import { useScratchpad } from "./use-scratchpad"

type Kind = "idea" | "proposal" | "requirement" | "task"
type Shape = "single" | "split"
type After = "mark_converted" | "archive" | "keep"
type Item = { title: string; bodyMd: string; include: boolean }
const kinds: Kind[] = ["idea", "proposal", "requirement", "task"]
const strategyLabels: Record<SplitStrategy, string> = {
  headings: "按二级标题",
  checklist: "按清单",
  bullets: "按列表项",
}
const afterLabels: Record<After, string> = {
  mark_converted: "标记已转换",
  archive: "归档草稿",
  keep: "继续编辑",
}

function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string
  value: T
  onChange: (v: T) => void
  options: [T, React.ReactNode][]
}) {
  return (
    <ToggleGroup
      aria-label={label}
      variant="outline"
      size="sm"
      spacing={0}
      className="w-full"
      value={[value]}
      onValueChange={(v) => {
        if (v[0]) onChange(v[0] as T)
      }}
    >
      {options.map(([v, l]) => (
        <ToggleGroupItem key={v} value={v} className="flex-1">
          {l}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

/** Always mounted: the last draft stays rendered until the close animation completes. */
export function ConvertDialog() {
  const wb = useWorkbench()
  const store = useScratchpad()
  const [shownId, setShownId] = useState<string | null>(null)
  useEffect(() => {
    if (wb.convertId) setShownId(wb.convertId)
  }, [wb.convertId])
  const open = !!wb.convertId
  const draft = shownId ? store.server.get(shownId) : undefined
  const body = (shownId && store.view(shownId)) || draft
  const md = body?.bodyMd ?? ""

  const [kind, setKind] = useState<Kind>("proposal")
  const [shape, setShape] = useState<Shape>("split")
  const [strategy, setStrategy] = useState<SplitStrategy>("headings")
  const [projectId, setProjectId] = useState("none")
  const [parentId, setParentId] = useState("")
  const [items, setItems] = useState<Item[]>([])
  const [after, setAfter] = useState<After>("mark_converted")
  const [wrap, setWrap] = useState(true)
  const [locate, setLocate] = useState(true)
  const [busy, setBusy] = useState(false)

  const counts = useMemo(
    () =>
      Object.fromEntries(
        (Object.keys(strategyLabels) as SplitStrategy[]).map((s) => [
          s,
          splitDraft(md, s).length,
        ]),
      ) as Record<SplitStrategy, number>,
    [md],
  )

  useEffect(() => {
    if (!open || !draft) return
    const detected = detectStrategy(md)
    setKind("proposal")
    setShape(detected ? "split" : "single")
    setStrategy(detected ?? "headings")
    setProjectId(draft.projectId ?? (wb.space === "none" ? "none" : wb.space))
    setParentId("")
    setAfter("mark_converted")
    setWrap(true)
    setLocate(true)
    // Reset only when a different draft opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, draft?.id])

  useEffect(() => {
    setItems(splitDraft(md, strategy).map((i) => ({ ...i, include: true })))
  }, [md, strategy])

  const pid = projectId === "none" ? null : projectId
  const canvas = useResource<Canvas>(
    "/canvas?space=" + encodeURIComponent(projectId),
    { enabled: open && kind === "task" },
  )
  const requirements: Option[] = [
    ["", "不挂到需求"],
    ...(canvas.data?.nodes ?? [])
      .filter((n) => n.nodeKind === "requirement" && n.status === "open")
      .map((n) => [n.id, n.title] as Option),
  ]

  const isTree = kind === "requirement" && shape === "split"
  const included = items.filter((i) => i.include && i.title.trim())
  const createCount =
    shape === "single" ? 1 : isTree ? included.length + 1 : included.length
  const unit = isTree ? "个节点" : "个" + kindNames[kind]
  const valid = !!draft && (shape === "single" || included.length > 0) && !!body?.title.trim()
  const submitLabel = isTree
    ? `创建需求 + ${included.length} 个子 Task`
    : `创建 ${createCount} ${unit}`

  const submit = () =>
    act(async () => {
      if (!draft || !body) return
      setBusy(true)
      try {
        await store.flush(draft.id)
        const currentState = store.state(draft.id)
        if (currentState === "conflict")
          throw Error("草稿有版本冲突，请先在写入板处理")
        if (currentState !== "saved")
          throw Error("草稿尚未同步到本机服务，请稍后重试")
        const fresh = store.server.get(draft.id) ?? draft
        const mode = shape === "single" ? "single" : isTree ? "tree" : "batch"
        const res = await api<ConvertResult>("/drafts/" + draft.id + "/convert", "POST", {
          expectedRevision: fresh.revision,
          projectId: pid,
          nodeKind: kind,
          mode,
          title: mode === "batch" ? undefined : body.title.trim(),
          items:
            mode === "single"
              ? [{ title: body.title.trim(), bodyMd: md }]
              : included.map(({ title, bodyMd }) => ({ title: title.trim(), bodyMd })),
          parentRequirementId: kind === "task" && parentId ? parentId : undefined,
          wrapInFrame: wrap,
          after,
        })
        replaceDraft(res.draft)
        wb.setActiveDraft(res.draft.id)
        wb.setConvertId(null)
        await refresh()
        const target = res.frameId ?? res.created[0]?.id
        const tasks = res.created.filter((n) => n.nodeKind === "task")
        toast.success(`已创建 ${res.created.length} 个节点`, {
          description: res.frameId ? "已收进「MD · " + fresh.title + "」矩形框" : undefined,
          action: tasks.length
            ? {
                label: "去后厨看板",
                onClick: () =>
                  wb.openInKitchen({
                    taskId: tasks[0].id,
                    requirementId:
                      kind === "task"
                        ? parentId || null
                        : (res.created.find((n) => n.nodeKind === "requirement")?.id ?? null),
                    projectId: pid,
                  }),
              }
            : target
              ? {
                  label: "定位",
                  onClick: () => wb.locateOnCanvas({ id: target, projectId: pid }),
                }
              : undefined,
        })
        if (locate && target) wb.locateOnCanvas({ id: target, projectId: pid })
      } finally {
        setBusy(false)
      }
    })

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) wb.setConvertId(null)
      }}
      onOpenChangeComplete={(v) => {
        if (!v) setShownId(null)
      }}
    >
      <DialogContent className="flex max-h-[min(720px,calc(100dvh-2rem))] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>转换为节点</DialogTitle>
          <DialogDescription className="truncate">
            {body?.title ? "「" + body.title + "」" : "草稿"} 转为画布上的节点
          </DialogDescription>
        </DialogHeader>
          <ScrollArea className="-mx-4 flex min-h-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:h-auto *:data-[slot=scroll-area-viewport]:min-h-0 *:data-[slot=scroll-area-viewport]:flex-1">
          <div className="flex flex-col gap-4 px-4">
            <Field label="目标类型">
              <Segmented
                label="目标类型"
                value={kind}
                onChange={(k) => {
                  setKind(k)
                  if (k !== "task") setParentId("")
                }}
                options={kinds.map((k) => [
                  k,
                  <>
                    <KindTile kind={k} />
                    {kindNames[k]}
                  </>,
                ])}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="方式">
                <Segmented
                  label="转换方式"
                  value={shape}
                  onChange={setShape}
                  options={[
                    ["single", "整篇转为 1 个"],
                    ["split", kind === "requirement" ? "需求 + 子 Task" : "按结构拆分"],
                  ]}
                />
              </Field>
              <Field label="拆分策略">
                <OptionSelect
                  label="拆分策略"
                  size="sm"
                  className="w-full"
                  disabled={shape === "single"}
                  value={strategy}
                  options={(Object.keys(strategyLabels) as SplitStrategy[]).map((s) => [
                    s,
                    `${strategyLabels[s]} · ${counts[s]} 条`,
                  ])}
                  onValueChange={(v) => setStrategy(v as SplitStrategy)}
                />
              </Field>
              <Field label="工作空间">
                <WorkspacePicker
                  label="转换目标工作空间"
                  projects={wb.projects}
                  value={projectId}
                  onValueChange={(v) => {
                    setProjectId(v)
                    setParentId("")
                  }}
                  className="w-full"
                />
              </Field>
              {kind === "task" && (
                <Field label="挂到需求">
                  <OptionSelect
                    label="挂到需求"
                    size="sm"
                    className="w-full"
                    value={parentId}
                    options={requirements}
                    onValueChange={setParentId}
                  />
                </Field>
              )}
            </div>
            <Frame spacing="sm">
              <FrameHeader className="flex-row items-center justify-between gap-2">
                <FrameTitle className="tabular-nums">
                  将创建 {createCount} {unit}
                </FrameTitle>
                {shape === "split" && (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    已选 {included.length}/{items.length}
                  </span>
                )}
              </FrameHeader>
              <FramePanel className="flex flex-col gap-2">
                {shape === "single" || isTree ? (
                  <div className="flex items-start gap-2">
                    <KindTile kind={kind} />
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="truncate text-sm font-medium">{body?.title}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {summary(md) ?? "整篇正文"}
                      </span>
                    </div>
                  </div>
                ) : null}
                {shape === "split" &&
                  (items.length ? (
                    <div className={isTree ? "flex flex-col gap-2 border-l border-border pl-3" : "flex flex-col gap-2"}>
                      {items.map((it, i) => (
                        <div key={i} className="flex items-start gap-2">
                          <Checkbox
                            aria-label={"包含 " + it.title}
                            className="mt-2"
                            checked={it.include}
                            onCheckedChange={(v) =>
                              setItems((old) =>
                                old.map((x, k) => (k === i ? { ...x, include: v } : x)),
                              )
                            }
                          />
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <Input
                              aria-label={"第 " + (i + 1) + " 条标题"}
                              value={it.title}
                              disabled={!it.include}
                              onChange={(e) =>
                                setItems((old) =>
                                  old.map((x, k) =>
                                    k === i ? { ...x, title: e.target.value } : x,
                                  ),
                                )
                              }
                            />
                            {it.bodyMd && (
                              <span className="truncate text-xs text-muted-foreground">
                                {summary(it.bodyMd)}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      这篇草稿没有可按「{strategyLabels[strategy]}」拆分的结构，可改用整篇转换。
                    </p>
                  ))}
              </FramePanel>
            </Frame>
            <Field label="转换后">
              <Segmented
                label="转换后处理"
                value={after}
                onChange={setAfter}
                options={(Object.keys(afterLabels) as After[]).map((a) => [a, afterLabels[a]])}
              />
            </Field>
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={wrap} onCheckedChange={setWrap} />
                多个节点时收进「MD · 标题」矩形框
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={locate} onCheckedChange={setLocate} />
                完成后定位
              </label>
            </div>
          </div>
        </ScrollArea>
        <DialogFooter className="shrink-0">
          <Button type="button" variant="outline" onClick={() => wb.setConvertId(null)}>
            取消
          </Button>
          <Button type="button" disabled={!valid || busy} onClick={() => void submit()}>
            <Wand2 />
            {submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
