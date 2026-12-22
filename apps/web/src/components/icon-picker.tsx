import { useEffect, useRef, useState } from "react"
import { SmilePlus } from "lucide-react"
import { IconName, ProjectIcon, type ProjectColor, type WorkNode } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { act, write } from "@/lib/api"
import { CustomGlyph, projectColorLabels, PROJECT_COLORS, projectBarClass } from "./project-identity"

const categories = {
  工作: ["✍️", "🔎", "📌", "🎯", "🧪", "🗂️", "💡", "💻"],
  物品: ["🍳", "🍜", "☕", "🎨", "🎁", "🔑", "🧩", "🛠️"],
  自然: ["⚡", "🌿", "🌈", "🌻", "🐭", "🐙", "🍄", "🌙"],
  心情: ["😀", "🤔", "🥳", "😍", "❤️", "🙌", "🔥", "✨"],
}

export function ColorWheel({ label, value, onChange, disabled }: {
  label: string
  value: string | null
  onChange: (value: string) => void
  disabled?: boolean
}) {
  const ref = useRef<HTMLInputElement>(null)
  // React's onChange also fires for every input while dragging a native palette.
  useEffect(() => {
    const input = ref.current!
    const commit = () => onChange(input.value)
    input.addEventListener("change", commit)
    return () => input.removeEventListener("change", commit)
  }, [onChange, value])
  return (
    <label className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <input type="color" ref={ref} key={value} aria-label={label} disabled={disabled}
        className="size-6 cursor-pointer" defaultValue={value?.startsWith("#") ? value : "#7864cf"} />
      自选
    </label>
  )
}

type IconFields = Pick<WorkNode, "icon" | "iconColor">

export function IconPicker({ icon, iconColor, onChange, label, fallback }: IconFields & {
  onChange: (next: IconFields) => void
  label: string
  fallback?: React.ReactNode
}) {
  const [category, setCategory] = useState<keyof typeof categories>("工作")
  const [input, setInput] = useState("")
  const valid = ProjectIcon.safeParse(input).success
  const select = (next: string | null) => {
    setInput("")
    onChange({ icon: next, iconColor: IconName.options.some((name) => name === next) ? iconColor : null })
  }
  return (
    <Popover>
      <PopoverTrigger render={
        <Button type="button" size="icon-sm" variant="outline" aria-label={label} title={label} />
      }>
        {icon ? <CustomGlyph icon={icon} color={iconColor} /> : fallback ?? <SmilePlus />}
      </PopoverTrigger>
      <PopoverContent align="start" className="nokey max-h-(--available-height) max-w-[calc(100vw-24px)] overflow-auto overscroll-contain">
        <div className="flex items-center justify-between gap-2">
          <PopoverTitle>{label}</PopoverTitle>
          <Button type="button" size="xs" variant="ghost" onClick={() => select(null)}>清除图标</Button>
        </div>
        <div className="flex gap-1">
          {(Object.keys(categories) as (keyof typeof categories)[]).map((name) => (
            <Button type="button" key={name} size="xs" variant={category === name ? "secondary" : "ghost"}
              aria-pressed={category === name} onClick={() => setCategory(name)}>{name}</Button>
          ))}
        </div>
        <div className="grid grid-cols-8 gap-1" role="group" aria-label={category + " Emoji"}>
          {categories[category].map((emoji) => (
            <Button type="button" key={emoji} size="icon-sm" variant={icon === emoji ? "secondary" : "ghost"}
              aria-pressed={icon === emoji} onClick={() => select(emoji)}>{emoji}</Button>
          ))}
        </div>
        <div className="flex gap-2">
          <Input size="sm" aria-label="自填 Emoji" placeholder="输入一个 Emoji" value={input}
            aria-invalid={!!input && !valid} onChange={(event) => setInput(event.target.value)} />
          <Button type="button" size="sm" variant="outline" disabled={!valid} onClick={() => select(input)}>使用</Button>
        </div>
        <span className="text-xs font-medium text-muted-foreground">线条图标 · 可调色</span>
        <div className="grid grid-cols-8 gap-1" role="group" aria-label="Lucide 图标">
          {IconName.options.map((name) => (
            <Button key={name} type="button" size="icon-sm" variant={icon === name ? "secondary" : "ghost"}
              title={name} aria-label={name} aria-pressed={icon === name} onClick={() => select(name)}>
              <CustomGlyph icon={name} color={iconColor} />
            </Button>
          ))}
        </div>
        {IconName.options.some((name) => name === icon) && (
          <IconColors value={iconColor} onChange={(color) => onChange({ icon, iconColor: color })} />
        )}
      </PopoverContent>
    </Popover>
  )
}

function IconColors({ value, onChange }: {
  value: ProjectColor | null
  onChange: (value: ProjectColor | null) => void
}) {
  return (
    <div role="group" aria-label="图标颜色" className="flex flex-wrap items-center gap-1">
      {PROJECT_COLORS.map((color) => (
        <Button key={color} type="button" size="icon-xs" variant={value === color ? "outline" : "ghost"}
          aria-label={projectColorLabels[color]} aria-pressed={color === value} onClick={() => onChange(color)}>
          <span className={"size-3 rounded-full " + projectBarClass[color]} />
        </Button>
      ))}
      <ColorWheel label="自选图标颜色" value={value} onChange={onChange} />
      <Button type="button" size="xs" variant="ghost" onClick={() => onChange(null)}>恢复默认</Button>
    </div>
  )
}

export function CardIconPicker({ node }: { node: WorkNode }) {
  return (
    <IconPicker label="设置卡片图标" icon={node.icon} iconColor={node.iconColor}
      onChange={(next) => void act(() => write("/nodes/" + node.id, "PATCH", next))} />
  )
}
