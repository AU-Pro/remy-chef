import { useEffect, useState, type ReactNode } from "react"
import { Archive, Snowflake, Sun } from "lucide-react"
import { WorkbenchSettingsIcon } from "@/components/scenes/rubber-hose-icons"
import { priorityOf, type WorkNode } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Field, OptionSelect, PromptProvider, type Option } from "@/components/common"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { importanceLevels, urgencyLevels } from "@/components/signal-row"
import { PriorityBadge } from "@/components/priority-badge"
import { CardBorderPicker, CardColorPicker } from "@/features/board/card-color-picker"
import { act, write } from "@/lib/api"
import { freezeControl, useArchiveNode } from "./node-actions"
import { saveVersion, versionEdits, versionKey } from "./target-version"
import { PriorityPad, type Rating } from "./priority-pad"
import { usePaintState } from "@/app/use-card-paint"

type Properties = Pick<WorkNode,
  "id" | "title" | "projectId" | "importance" | "urgency" | "targetVersion"
  | "cardColor" | "cardWash" | "borderWidth" | "borderColor"
>
const importanceOptions: Option[] = importanceLevels.map((label, index) => [String(index), label])
const urgencyOptions: Option[] = urgencyLevels.map((label, index) => [String(index), label])

export function CardProperties({ n, historyScope }: { n: Properties; historyScope?: string }) {
  const [preview, setPreview] = useState<Rating | null>(null)
  const shown = preview ?? n
  const priority = priorityOf(shown.importance, shown.urgency)
  const [value, setValue] = useState(() =>
    versionEdits.get(n.id)?.value ?? localStorage.getItem(versionKey(n.id)) ?? n.targetVersion ?? "")
  useEffect(() => () => saveVersion(n.id), [n.id])
  const saveAxis = (key: "importance" | "urgency", next: number) =>
    void act(() => write("/nodes/" + n.id, "PATCH", { [key]: next }, historyScope))
  return (
    <>
      <div className="flex items-center gap-2">
        <OptionSelect
          label="重要度"
          size="sm"
          className="min-w-0 flex-1"
          value={String(shown.importance)}
          options={importanceOptions}
          onValueChange={(v) => saveAxis("importance", Number(v))}
        />
        <PriorityBadge priority={priority} pendingLabel />
        <OptionSelect
          label="紧急度"
          size="sm"
          className="min-w-0 flex-1"
          value={String(shown.urgency)}
          options={urgencyOptions}
          onValueChange={(v) => saveAxis("urgency", Number(v))}
        />
      </div>
      <PriorityPad node={n} historyScope={historyScope} value={shown} onPreview={setPreview} />
      <Field label="演进版本">
        <Input
          size="sm"
          aria-label="演进版本"
          value={value}
          placeholder="例如 v0.5"
          onBlur={() => saveVersion(n.id)}
          onChange={(event) => {
            const text = event.currentTarget.value
            const edit = versionEdits.get(n.id) ?? { saved: n.targetVersion ?? "", value: "" }
            localStorage.setItem(versionKey(n.id), text)
            edit.value = text
            edit.historyScope = historyScope
            versionEdits.set(n.id, edit)
            setValue(text)
          }}
        />
        <span className="font-normal text-muted-foreground">仅自己查看</span>
      </Field>
      <CardColorPicker n={n} historyScope={historyScope} />
      <CardBorderPicker n={n} historyScope={historyScope} />
    </>
  )
}

export function TaskPropertyActions({ node }: { node: WorkNode }) {
  const freeze = freezeControl(node)
  const archive = useArchiveNode()
  return (
    <div className="flex shrink-0 items-center gap-2 border-t pt-2">
      <Button type="button" size="sm" variant="outline" disabled={freeze.disabled} onClick={freeze.onClick}>
        {node.status === "snoozed" ? <Sun aria-hidden /> : <Snowflake aria-hidden />}
        {freeze.label}
      </Button>
      <Button type="button" size="sm" variant="destructive-ghost" className="ml-auto"
        onClick={() => void act(() => archive(node.id))}>
        <Archive aria-hidden />归档
      </Button>
    </div>
  )
}

export function CardPropertiesButton({ node, disabled, historyScope, children }: {
  node: Properties
  children?: ReactNode
  disabled?: boolean
  historyScope?: string
}) {
  const [open, setOpen] = useState(false)
  const { brush } = usePaintState()
  useEffect(() => {
    if (brush) setOpen(false)
  }, [brush])
  return (
    <span className="nodrag nopan nokey inline-flex"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={
          <Button type="button" size="icon-xs" variant="ghost" disabled={disabled} title="属性"
            aria-label={"卡片属性 · " + node.title} className="text-muted-foreground" />
        }>
          <WorkbenchSettingsIcon />
        </PopoverTrigger>
        <PopoverContent
          align="end"
          collisionPadding={12}
          className="nodrag nopan nokey nowheel w-[23.5rem] max-h-(--available-height) max-w-[calc(100vw-24px)] overflow-auto overscroll-contain"
        >
          <PopoverTitle>卡片属性</PopoverTitle>
          <CardProperties n={node} historyScope={historyScope} />
          {children && <PromptProvider>{children}</PromptProvider>}
        </PopoverContent>
      </Popover>
    </span>
  )
}
