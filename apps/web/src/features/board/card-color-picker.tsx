import { useEffect, useId, useRef, useState, type CSSProperties } from "react"
import { useIsMutating, useMutation } from "@tanstack/react-query"
import { Check } from "lucide-react"
import { toast } from "sonner"
import type { CardColor, CardScheme, CardWash, WorkNode } from "@remy/shared"
import { PaintBrushIcon } from "@/components/scenes/rubber-hose-icons"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  cardColorLabel, cardColorLabels, cardSwatches, displayTone, safeCardColor,
} from "@/components/card-colors"
import {
  cardColorKey, copyCardScheme, startBrush, useCardSchemeMutation, usePaintState,
} from "@/app/use-card-paint"
import { client, write } from "@/lib/api"
import { cn } from "cn"

const washOptions: { value: "default" | CardWash; label: string }[] = [
  { value: "default", label: "默认" },
  { value: "deeper", label: "加深" },
  { value: "fade", label: "减淡到白" },
]

const selectedTone = "dark:aria-pressed:bg-primary/30 dark:aria-pressed:text-foreground dark:data-[state=on]:bg-primary/30"

function SwatchCheck() {
  return (
    <Check
      aria-hidden
      className="pointer-events-none absolute inset-0 m-auto size-3 text-white drop-shadow-[0_0_1.5px_rgb(0_0_0/0.85)]"
    />
  )
}

function CustomColorWheel({
  label,
  value,
  disabled,
  onCommit,
}: {
  label: string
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
        aria-label={label}
        disabled={disabled}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        value={(shown ?? "#8B5CF6").toLowerCase()}
      />
    </label>
  )
}

function ColorSwatches({ target, current, saving, onChange }: {
  target: "卡片" | "边框"
  current: CardColor | null
  saving: boolean
  onChange: (color: CardColor | null) => void
}) {
  const name = useId()
  const prefix = target === "边框" ? "边框 · " : ""
  const followLabel = prefix + "跟随项目（默认）"
  return (
    <div className="flex items-stretch gap-2 pt-1 [--swatch-size:1.75rem] max-[320px]:gap-1.5">
      <div className="flex w-7 shrink-0 flex-col gap-2">
        <span className="relative inline-flex">
          <input
            type="radio"
            name={name}
            data-default=""
            aria-label={followLabel}
            title={followLabel}
            checked={current == null}
            aria-disabled={saving}
            onChange={() => onChange(null)}
            className="card-swatch card-picker-swatch"
          />
        </span>
        <CustomColorWheel
          label={`自选${target}颜色`}
          value={current?.startsWith("#") ? current : null}
          disabled={saving}
          onCommit={onChange}
        />
      </div>
      <Separator orientation="vertical" />
      <div className="grid grid-cols-7 gap-2 max-[320px]:gap-1.5">
        {cardSwatches.map((color) => {
          const tone = displayTone(color)
          const label = prefix + (cardColorLabels.get(color) ?? color)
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
                onChange={() => onChange(color)}
                className="card-swatch card-picker-swatch bg-(--swatch-light) dark:bg-(--swatch-dark)"
                style={{ "--swatch-light": tone.light, "--swatch-dark": tone.dark } as CSSProperties}
              />
              {checked && <SwatchCheck />}
            </span>
          )
        })}
      </div>
    </div>
  )
}

export function CardColorPicker({
  n,
  historyScope,
}: {
  n: Pick<WorkNode, "id" | "title" | "projectId" | "cardColor" | "cardWash">
  historyScope?: string
}) {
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
      <ColorSwatches
        target="卡片"
        current={current}
        saving={saving}
        onChange={(cardColor) => mutate({ cardColor })}
      />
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
            className={selectedTone}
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

type CardBorder = Pick<WorkNode, "borderWidth" | "borderColor">

export function CardBorderPicker({ n, historyScope }: {
  n: CardBorder & { id: string }
  historyScope?: string
}) {
  const enabled = n.borderWidth > 0
  const save = useMutation({
    mutationFn: (patch: Partial<CardBorder>) => write("/nodes/" + n.id, "PATCH", patch, historyScope),
  })

  return (
    <fieldset aria-busy={save.isPending} className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-xs font-medium text-muted-foreground">卡片边框</legend>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={save.isPending}
          onClick={() => save.mutate(enabled ? { borderWidth: 0 } : { borderWidth: 2, borderColor: null })}
        >
          {enabled ? "关闭边框" : "开启边框"}
        </Button>
        {enabled ? (
          <ToggleGroup
            variant="outline"
            size="sm"
            spacing={0}
            aria-label="边框粗细"
            disabled={save.isPending}
            value={[String(n.borderWidth)]}
            onValueChange={([width]) => {
              if (width) save.mutate({ borderWidth: Number(width) })
            }}
          >
            {[1, 2, 3, 4].map((width) => (
              <ToggleGroupItem
                key={width}
                value={String(width)}
                aria-label={`边框 ${width} px`}
                className={selectedTone}
              >
                {width} px
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        ) : (
          <span className="text-xs text-muted-foreground">2 px · 跟随项目</span>
        )}
      </div>
      {enabled && (
        <>
          <span className="text-xs text-muted-foreground">{cardColorLabel(n.borderColor)}</span>
          <ColorSwatches
            target="边框"
            current={safeCardColor(n.borderColor)}
            saving={save.isPending}
            onChange={(borderColor) => {
              if (!save.isPending) save.mutate({ borderColor })
            }}
          />
        </>
      )}
      {save.isError && (
        <div role="status" className="flex items-center gap-2 text-sm">
          {save.error.message}
          <Button type="button" size="sm" variant="outline" onClick={() => save.mutate(save.variables)}>
            重试
          </Button>
        </div>
      )}
    </fieldset>
  )
}
