import { useEffect, useState } from "react"
import { Trash2 } from "lucide-react"
import {
  DEFAULT_T3_ENGINE,
  T3Engine,
  T3_ENGINE_PRESETS,
  matchT3EnginePreset,
  normalizeT3Engine,
  type T3Engine as Engine,
  WORKFLOW_MODE_DIRECTIVES,
} from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Field } from "@/components/common"

export const LAST_ENGINE_KEY = "remy.t3.lastEngine.v1"

export function readLastEngine(): Engine | null {
  try {
    const raw = localStorage.getItem(LAST_ENGINE_KEY)
    if (!raw) return null
    const parsed = T3Engine.safeParse(JSON.parse(raw))
    return parsed.success ? normalizeT3Engine(parsed.data) : null
  } catch {
    return null
  }
}

export function writeLastEngine(engine: Engine) {
  localStorage.setItem(LAST_ENGINE_KEY, JSON.stringify(normalizeT3Engine(engine)))
}

export type EngineEditorProps = {
  value: Engine | null
  onChange: (engine: Engine | null) => void
  onValidityChange: (valid: boolean) => void
  allowInherit: boolean
  disabled?: boolean
}

function draftFor(value: Engine | null, custom = !!value && !matchT3EnginePreset(value)) {
  const engine = value ?? DEFAULT_T3_ENGINE
  return {
    source: value,
    custom,
    provider: engine.providerInstanceId,
    model: engine.model,
    options: engine.options.length ? engine.options : [{ id: "", value: "" }],
    valid: true,
  }
}

export function EngineEditor({
  value,
  onChange,
  onValidityChange,
  allowInherit,
  disabled,
}: EngineEditorProps) {
  const [draft, setDraft] = useState(() => draftFor(value))
  // Keep unfinished rows and input order when the parent echoes our normalized value.
  // A different source means the project or the reviewed configuration was replaced.
  if (draft.source !== value) setDraft(draftFor(value))
  const { custom, provider, model, options } = draft
  const selected = custom ? "custom" : value ? matchT3EnginePreset(value)?.id : "inherit"

  useEffect(() => {
    onValidityChange(draft.valid)
  }, [draft.valid, onValidityChange])

  const choose = (engine: Engine | null, custom = false) => {
    setDraft(draftFor(engine, custom))
    onChange(engine)
  }

  const edit = (changes: Partial<Pick<typeof draft, "provider" | "model" | "options">>) => {
    const next = { ...draft, ...changes }
    const parsed = T3Engine.safeParse({
      providerInstanceId: next.provider,
      model: next.model,
      options: next.options.filter((item) => item.id || item.value),
      workflowMode: value?.workflowMode ?? "inherit",
    })
    if (!parsed.success) {
      setDraft({ ...next, valid: false })
      return
    }
    const engine = normalizeT3Engine(parsed.data)
    setDraft({ ...next, source: engine, valid: true })
    onChange(engine)
  }

  return (
    <div className="flex flex-col gap-3">
      <ToggleGroup
        variant="outline"
        size="sm"
        spacing={1}
        aria-label="T3 主控预设"
        className="flex w-full flex-wrap"
        value={selected ? [selected] : []}
        disabled={disabled}
        onValueChange={(next) => {
          const id = next[0]
          if (!id) return
          if (id === "inherit") {
            choose(null)
            return
          }
          if (id === "custom") {
            choose(value ?? DEFAULT_T3_ENGINE, true)
            return
          }
          const match = T3_ENGINE_PRESETS.find((item) => item.id === id)
          if (!match) return
          choose(match.engine)
        }}
      >
        {allowInherit && <ToggleGroupItem value="inherit">未设置 / 系统默认</ToggleGroupItem>}
        {T3_ENGINE_PRESETS.map((item) => (
          <ToggleGroupItem key={item.id} value={item.id}>
            {item.label}
          </ToggleGroupItem>
        ))}
        <ToggleGroupItem value="custom">自定义</ToggleGroupItem>
      </ToggleGroup>
      {custom && (
        <div className="flex flex-col gap-2">
          <Field label="Provider">
            <Input size="sm" value={provider} disabled={disabled}
              onChange={(event) => edit({ provider: event.target.value })} />
          </Field>
          <Field label="模型">
            <Input size="sm" value={model} disabled={disabled}
              onChange={(event) => edit({ model: event.target.value })} />
          </Field>
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">模型选项</span>
            {options.map((item, index) => (
              <div key={index} className="flex items-center gap-2">
                <Input
                  size="sm"
                  aria-label={"选项名 " + (index + 1)}
                  placeholder="reasoningEffort"
                  value={item.id}
                  disabled={disabled}
                  onChange={(event) => {
                    edit({ options: options.map((row, i) => i === index ? { ...row, id: event.target.value } : row) })
                  }}
                />
                <Input
                  size="sm"
                  aria-label={"选项值 " + (index + 1)}
                  placeholder="ultra"
                  value={item.value}
                  disabled={disabled}
                  onChange={(event) => {
                    edit({ options: options.map((row, i) => i === index ? { ...row, value: event.target.value } : row) })
                  }}
                />
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={"删除模型选项 " + (index + 1)}
                  disabled={disabled}
                  onClick={() => edit({ options: options.filter((_, i) => i !== index) })}
                >
                  <Trash2 aria-hidden />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled || options.length >= 16}
              onClick={() => edit({ options: [...options, { id: "", value: "" }] })}
            >
              添加选项
            </Button>
            <p className="text-xs text-muted-foreground">模型选项不可填写凭据类名称，例如 token、secret 或 password。</p>
          </div>
        </div>
      )}
      {selected !== "inherit" && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={(value?.workflowMode ?? "inherit") === "multi_agent"}
            disabled={disabled || !value}
            onCheckedChange={(checked) => {
              if (!value) return
              const engine: Engine = { ...value, workflowMode: checked ? "multi_agent" : "inherit" }
              setDraft({ ...draft, source: engine })
              onChange(engine)
            }}
          />
          {allowInherit ? "默认附加多 agent 模式指令" : WORKFLOW_MODE_DIRECTIVES.multi_agent}
        </label>
      )}
      {allowInherit && (
        <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => choose(null)}>
          恢复默认
        </Button>
      )}
    </div>
  )
}
