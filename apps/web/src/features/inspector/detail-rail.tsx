import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { GitMerge, History, ListChecks, MessagesSquare, SlidersHorizontal, Snowflake, Sun, X } from "lucide-react"
import { InlineDetailRail } from "@/app/workbench-state"
import { saveVersion, useVersionRecovery, versionEdits, versionKey } from "./target-version"
import type { Detail, Process, WorkNode } from "@remy/shared"
import { act, write } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, OptionSelect, type Option } from "@/components/common"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { CardColorPicker } from "@/features/board/card-color-picker"
import type { InspectorActions } from "./inspector-parts"
import { RequirementTools } from "./node-editor"
import { TaskStages, TaskHistory } from "./task-process-card"
import { ExecutionData } from "./execution"
import { TaskBatches } from "./task-batches"

const levels: Option[] = ["未标记", "低", "中", "高"].map((v, i) => [String(i), v])

function Properties({ n }: { n: WorkNode }) {
  const [value, setValue] = useState(() =>
    versionEdits.get(n.id)?.value ?? localStorage.getItem(versionKey(n.id)) ?? n.targetVersion ?? "")
  useEffect(() => () => saveVersion(n.id), [n.id])
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        {(["importance", "urgency"] as const).map((key, i) => (
          <Field key={key} label={i ? "紧急度" : "重要度"}>
            <OptionSelect
              label={i ? "紧急度" : "重要度"}
              size="default"
              className="w-full"
              value={String(n[key])}
              options={levels}
              onValueChange={(v) =>
                void act(() => write("/nodes/" + n.id, "PATCH", { [key]: Number(v) }))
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
              versionEdits.set(n.id, edit)
              setValue(text)
            }}
          />
        </Field>
      </div>
      {n.nodeKind === "task" && <CardColorPicker n={n} />}
    </>
  )
}

export function DetailRail({ d, p }: { d: Detail | Process; p: InspectorActions }) {
  const [active, setActive] = useState<{ label: string; pinned: boolean } | null>(null)
  const content = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const n = d.node
  useVersionRecovery(n.id, n.targetVersion)
  const horizontal = useContext(InlineDetailRail)
  const rail = useRef<HTMLDivElement>(null)
  const [side, setSide] = useState<"left" | "right">("left")
  useLayoutEffect(() => {
    const popup = rail.current?.closest(".canvas-inspector")
    if (!popup) return
    const align = () => setSide(popup.getAttribute("data-side") === "right" ? "right" : "left")
    align()
    const observer = new MutationObserver(align)
    observer.observe(popup, { attributes: true, attributeFilter: ["data-side"] })
    return () => observer.disconnect()
  }, [])
  function tool(label: string, icon: ReactNode, body: ReactNode) {
    const selected = active?.label === label
    const pinned = selected && active.pinned
    return (
      <Popover
        key={label}
        modal={false}
        open={selected}
        onOpenChange={(open, details) => {
          const reason = details.reason
          // The shared prompt is mounted outside this popover. Its fields and
          // option list belong to the ongoing action, so keep the pinned tool.
          if (pinned && reason === "outside-press" && document.querySelector(".dialog-shell[data-open]")) {
            details.cancel()
            return
          }
          if (reason === "focus-out" && pinned) {
            details.cancel()
            return
          }
          const innerPopup = reason === "escape-key" && (
            details.event.composedPath().some((el) => el instanceof Element && el.matches('[role=listbox],[role=menu],[data-slot=select-content],.dialog-shell')) ||
            document.querySelector('[data-slot=select-content][data-open],[role=menu][data-open]')
          )
          if (reason === "escape-key" && (innerPopup || (details.event as KeyboardEvent).isComposing || !pinned)) {
            details.cancel()
            details.allowPropagation()
            return
          }
          if (
            reason === "trigger-hover" &&
            (active?.pinned || content.current?.contains(document.activeElement))
          ) {
            details.cancel()
            return
          }
          if (reason === "escape-key" && pinned) trigger.current?.focus({ preventScroll: true })
          if (open && details.trigger instanceof HTMLElement)
            trigger.current = details.trigger
          if (reason === "trigger-press" && selected && !pinned) {
            setActive({ label, pinned: true })
          } else if (open) setActive({ label, pinned: reason === "trigger-press" })
          else setActive((current) => (current?.label === label ? null : current))
        }}
      >
        <PopoverTrigger
          openOnHover
          delay={200}
          closeDelay={150}
          render={
            <Button type="button" size="icon-sm" variant="ghost" aria-label={label} title={label} />
          }
        >
          {icon}
        </PopoverTrigger>
        <PopoverContent
          ref={selected ? content : undefined}
          side={horizontal ? "bottom" : side}
          collisionPadding={12}
          onFocusCapture={() => {
            setActive((current) => current?.label === label && !current.pinned
              ? { label, pinned: true } : current)
          }}
          align={horizontal ? "center" : "start"}
          data-rail-pinned={pinned || undefined}
          initialFocus={pinned}
          finalFocus={pinned}
          className={"detail-subpanel max-w-[calc(100vw-24px)] overflow-auto overscroll-contain " +
            (label === "执行阶段" ? "w-96" : "")}
        >
          <div className="flex shrink-0 items-center justify-between gap-2">
            <PopoverTitle className="font-semibold tracking-tight">{label}</PopoverTitle>
            {horizontal && (
              <Button type="button" size="icon-sm" variant="ghost" aria-label={"关闭" + label}
                onClick={() => setActive(null)}>
                <X />
              </Button>
            )}
          </div>
          {body}
        </PopoverContent>
      </Popover>
    )
  }
  const thaw = n.status === "snoozed"
  return (
    <div
      ref={rail}
      className="detail-rail flex items-center gap-1 text-muted-foreground"
      role="toolbar"
      aria-label="详情操作"
      aria-orientation={horizontal ? "horizontal" : "vertical"}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || !e.currentTarget.contains(e.target as Node)) return
        const keys = horizontal ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"]
        if (!keys.includes(e.key)) return
        const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")]
        const index = buttons.indexOf(e.target as HTMLButtonElement)
        e.preventDefault()
        buttons[(index + (e.key === keys[0] ? -1 : 1) + buttons.length) % buttons.length].focus()
      }}
    >
      {"history" in d ? (
        <>
          {tool("执行阶段", <ListChecks />,
            <ExecutionData taskId={n.id}>
              {(execution) => <TaskStages d={d} execution={execution} />}
            </ExecutionData>,
          )}
          {tool("T3 批次", <MessagesSquare />,
            <ExecutionData taskId={n.id}>
              {(execution) => <TaskBatches task={n} execution={execution} />}
            </ExecutionData>,
          )}
          {tool("流转日志／追溯", <History />,
            <ExecutionData taskId={n.id}>
              {(execution) => <TaskHistory d={d} p={p} execution={execution} />}
            </ExecutionData>,
          )}
        </>
      ) : (
        n.nodeKind === "requirement" &&
        tool("来源与子 Task", <GitMerge />, <RequirementTools d={d} p={p} />)
      )}
      {tool("属性", <SlidersHorizontal />, <Properties n={n} />)}
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={thaw ? "解冻" : "冻结"}
        title={thaw ? "解冻" : "冻结"}
        disabled={thaw ? n.cryoOverride !== "frozen" : n.status !== "open"}
        onClick={() =>
          void act(() =>
            write("/evolution/" + (thaw ? "unfreeze" : "freeze"), "POST", { nodeIds: [n.id] }),
          )
        }
      >
        {thaw ? <Sun /> : <Snowflake />}
      </Button>
    </div>
  )
}
