import { useEffect, useState, type PointerEvent, type ReactNode } from "react"
import { Archive, Snowflake, Sun } from "lucide-react"
import { WorkbenchSettingsIcon } from "@/components/scenes/rubber-hose-icons"
import { priorityOf, type WorkNode } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Field, OptionSelect, PromptProvider, type Option } from "@/components/common"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { levels } from "@/components/signal-row"
import { CardColorPicker } from "@/features/board/card-color-picker"
import { act, write } from "@/lib/api"
import { freezeControl, useArchiveNode } from "./node-actions"
import { saveVersion, versionEdits, versionKey } from "./target-version"

type Properties = Pick<WorkNode, "id" | "title" | "importance" | "urgency" | "targetVersion" | "cardColor">
const levelOptions: Option[] = levels.map((label, index) => [String(index), label])

function ratingAt(event: PointerEvent<HTMLDivElement>) {
  const box = event.currentTarget.getBoundingClientRect()
  const level = (fraction: number) => Math.max(0, Math.min(3, Math.floor(fraction * 4)))
  return {
    importance: 3 - level((event.clientY - box.top) / box.height),
    urgency: level((event.clientX - box.left) / box.width),
  }
}

function PriorityGrid({ node, historyScope }: { node: Properties; historyScope?: string }) {
  const [draft, setDraft] = useState<ReturnType<typeof ratingAt> | null>(null)
  const { urgency, importance } = draft ?? node
  const priority = priorityOf(importance, urgency)
  return (
    <div className="flex shrink-0 flex-col gap-1 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span>↑ 重要度 · {levels[importance]}</span>
        <span className="font-medium">{priority ?? "未分级"}</span>
        <span>紧急度 · {levels[urgency]} →</span>
      </div>
      <div role="group" aria-label="拖动调整重要度和紧急度" className="grid touch-none grid-cols-4 gap-1 select-none"
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.currentTarget.setPointerCapture(event.pointerId)
          setDraft(ratingAt(event))
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) setDraft(ratingAt(event))
        }}
        onPointerCancel={() => setDraft(null)}
        onPointerUp={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
          const next = ratingAt(event)
          setDraft(null)
          if (next.importance !== node.importance || next.urgency !== node.urgency)
            void act(() => write("/nodes/" + node.id, "PATCH", next, historyScope))
        }}
      >
        {[3, 2, 1, 0].map((y) => [0, 1, 2, 3].map((x) => {
          const selected = x === urgency && y === importance
          return (
            <span key={y * 4 + x} data-selected={selected || undefined}
              title={"重要度 " + levels[y] + " · 紧急度 " + levels[x]}
              className="grid min-h-7 cursor-crosshair place-items-center border bg-muted/50 text-muted-foreground tabular-nums data-selected:border-ring data-selected:bg-accent data-selected:font-semibold data-selected:text-accent-foreground data-selected:ring-2 data-selected:ring-ring">
              {priorityOf(y, x) ?? "–"}
            </span>
          )
        }))}
      </div>
    </div>
  )
}

export function CardProperties({ n, historyScope }: { n: Properties; historyScope?: string }) {
  const [value, setValue] = useState(() =>
    versionEdits.get(n.id)?.value ?? localStorage.getItem(versionKey(n.id)) ?? n.targetVersion ?? "")
  useEffect(() => () => saveVersion(n.id), [n.id])
  return (
    <>
      <PriorityGrid node={n} historyScope={historyScope} />
      <div className="grid grid-cols-2 gap-2">
        {(["importance", "urgency"] as const).map((key, i) => (
          <Field key={key} label={i ? "紧急度" : "重要度"}>
            <OptionSelect
              label={i ? "紧急度" : "重要度"}
              size="default"
              className="w-full"
              value={String(n[key])}
              options={levelOptions}
              onValueChange={(v) =>
                void act(() => write("/nodes/" + n.id, "PATCH", { [key]: Number(v) }, historyScope))
              }
            />
          </Field>
        ))}
        <Field label="目标版本" className="col-span-2">
          <Input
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
        </Field>
      </div>
      <CardColorPicker n={n} historyScope={historyScope} />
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
  return (
    <span className="nodrag nopan nokey inline-flex"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}>
      <Popover>
        <PopoverTrigger render={
          <Button type="button" size="icon-xs" variant="ghost" disabled={disabled} title="属性"
            aria-label={"卡片属性 · " + node.title} className="text-muted-foreground" />
        }>
          <WorkbenchSettingsIcon />
        </PopoverTrigger>
        <PopoverContent align="end" className="nodrag nopan nokey nowheel max-h-(--available-height) max-w-[calc(100vw-24px)] overflow-auto overscroll-contain">
          <PopoverTitle>卡片属性</PopoverTitle>
          <CardProperties n={node} historyScope={historyScope} />
          {children && <PromptProvider>{children}</PromptProvider>}
        </PopoverContent>
      </Popover>
    </span>
  )
}
