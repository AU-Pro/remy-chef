import { useEffect, useId, useRef, useState, type CSSProperties } from "react"
import { useIsMutating } from "@tanstack/react-query"
import { Check } from "lucide-react"
import { toast } from "sonner"
import type { CardScheme, CardWash, WorkNode } from "@remy/shared"
import { PaintBrushIcon } from "@/components/scenes/rubber-hose-icons"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  cardColorLabels, cardSwatches, displayTone, safeCardColor,
} from "@/components/card-colors"
import {
  cardColorKey, copyCardScheme, startBrush, useCardSchemeMutation, usePaintState,
} from "@/app/use-card-paint"
import { client } from "@/lib/api"
import { cn } from "cn"

const washOptions: { value: "default" | CardWash; label: string }[] = [
  { value: "default", label: "默认" },
  { value: "deeper", label: "加深" },
  { value: "fade", label: "减淡到白" },
]

function SwatchCheck() {
  return (
    <Check
      aria-hidden
      className="pointer-events-none absolute inset-0 m-auto size-3 text-white drop-shadow-[0_0_1.5px_rgb(0_0_0/0.85)]"
    />
  )
}

function CustomColorWheel({
  value,
  disabled,
  onCommit,
}: {
  value: string | null
  disabled?: boolean
  onCommit: (hex: string) => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  const commitRef = useRef(onCommit)
  commitRef.current = onCommit
  const [preview, setPreview] = useState<string | null>(null)
  const selected = !!value?.startsWith("#")
  const shown = preview ?? (selected ? value : null)

  useEffect(() => {
    const input = ref.current
    if (!input) return
    const onInput = () => setPreview(input.value)
    const onChange = () => {
      setPreview(null)
      commitRef.current(input.value)
    }
    input.addEventListener("input", onInput)
    input.addEventListener("change", onChange)
    return () => {
      input.removeEventListener("input", onInput)
      input.removeEventListener("change", onChange)
    }
  }, [])

  return (
    <label
      className={cn(
        "card-swatch card-picker-swatch relative inline-flex items-center justify-center",
        !shown && "card-color-wheel",
      )}
      data-selected={selected || preview ? true : undefined}
      style={shown ? { backgroundColor: shown } : undefined}
    >
      {(selected || preview) && <SwatchCheck />}
      <input
        ref={ref}
        type="color"
        aria-label="自选卡片颜色"
        disabled={disabled}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        value={(shown ?? "#8B5CF6").toLowerCase()}
      />
    </label>
  )
}

export function CardColorPicker({
  n,
  historyScope,
}: {
  n: Pick<WorkNode, "id" | "title" | "projectId" | "cardColor" | "cardWash">
  historyScope?: string
}) {
  const name = useId()
  const mutationKey = cardColorKey(n.id)
  const saving = useIsMutating({ mutationKey }) > 0
  const save = useCardSchemeMutation(n.id, historyScope)
  const { clipboard } = usePaintState()
  const current = safeCardColor(n.cardColor)
  const wash = n.cardWash ?? "default"

  const mutate = (payload: Partial<CardScheme>) => {
    if (client.isMutating({ mutationKey })) return
    save.mutate(payload)
  }

  return (
    <fieldset aria-busy={saving} className="flex flex-col gap-2">
      <legend className="mb-2 text-xs font-medium text-muted-foreground">卡片配色</legend>
      <div className="flex items-stretch gap-2 pt-1 [--swatch-size:1.75rem] max-[320px]:gap-1.5">
        <div className="flex w-7 shrink-0 flex-col gap-2">
          <span className="relative inline-flex">
            <input
              type="radio"
              name={name}
              data-default=""
              aria-label="跟随项目（默认）"
              title="跟随项目（默认）"
              checked={current == null}
              aria-disabled={saving}
              onChange={() => mutate({ cardColor: null })}
              className="card-swatch card-picker-swatch"
            />
          </span>
          <CustomColorWheel
            value={current?.startsWith("#") ? current : null}
            disabled={saving}
            onCommit={(cardColor) => mutate({ cardColor })}
          />
        </div>
        <Separator orientation="vertical" />
        <div className="grid grid-cols-7 gap-2 max-[320px]:gap-1.5">
          {cardSwatches.map((color) => {
            const tone = displayTone(color)
            const label = cardColorLabels.get(color) ?? color
            const checked = current === color
            return (
              <span key={color} className="relative inline-flex">
                <input
                  type="radio"
                  name={name}
                  aria-label={label}
                  title={label}
                  checked={checked}
                  aria-disabled={saving}
                  onChange={() => mutate({ cardColor: color })}
                  className="card-swatch card-picker-swatch bg-(--swatch-light) dark:bg-(--swatch-dark)"
                  style={{ "--swatch-light": tone.light, "--swatch-dark": tone.dark } as CSSProperties}
                />
                {checked && <SwatchCheck />}
              </span>
            )
          })}
        </div>
      </div>
      <ToggleGroup
        variant="outline"
        size="sm"
        spacing={0}
        aria-label="卡片渐变"
        value={[wash]}
        onValueChange={(value) => {
          const next = value[0]
          if (next === "default") mutate({ cardWash: null })
          else if (next === "deeper" || next === "fade") mutate({ cardWash: next })
        }}
      >
        {washOptions.map((item) => (
          <ToggleGroupItem
            key={item.value}
            value={item.value}
            className="dark:aria-pressed:bg-primary/30 dark:aria-pressed:text-foreground dark:data-[state=on]:bg-primary/30"
          >
            {item.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={saving}
          onClick={() => {
            copyCardScheme(n)
            toast.success("已复制配色")
          }}>
          复制配色
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={saving || !clipboard}
          onClick={() => clipboard && mutate(clipboard)}>
          粘贴配色
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={saving}
          onClick={() => startBrush(n)}>
          <PaintBrushIcon />
          格式刷
        </Button>
      </div>
    </fieldset>
  )
}
