import { useId, useState, type Dispatch, type SetStateAction } from "react"
import { ChevronDown } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { useMediaQuery } from "@/app/workbench-state"
import { summary } from "@/components/node-meta"

export type PreviewItem = {
  source: string
  sourceBody: string
  title: string
  bodyMd: string
  include: boolean
}

export function ConvertPreview({
  label,
  items,
  setItems,
  error,
  parentTitle,
}: {
  label: string
  items: PreviewItem[]
  setItems: Dispatch<SetStateAction<PreviewItem[]>>
  error: string
  parentTitle?: string
}) {
  const short = useMediaQuery("(max-height: 680px)")
  const [expanded, setExpanded] = useState<boolean>()
  const open = expanded ?? !short
  const id = useId()
  const update = (index: number, change: Partial<PreviewItem>) =>
    setItems((old) => old.map((item, i) => (i === index ? { ...item, ...change } : item)))
  return (
    <section
      aria-label="转换结果预览"
      className="convert-preview flex min-h-0 flex-col gap-1 rounded-xl px-3 py-2"
    >
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={open}
        aria-controls={id}
        className="shrink-0 justify-between"
        onClick={() => setExpanded(!open)}
      >
        预览 · {label}
        <ChevronDown className={open ? "rotate-180" : ""} />
      </Button>
      {error && (
        <p role="status" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {open && (
        <div
          id={id}
          className="convert-preview-list flex min-h-0 flex-col gap-1.5 overflow-y-auto overscroll-contain p-1"
        >
          {parentTitle && <strong className="text-sm">{parentTitle}</strong>}
          {items.map((item, i) => (
            <div key={i} className="flex items-center gap-2">
              <Checkbox
                checked={item.include}
                aria-label={"包含 " + item.title}
                onCheckedChange={(include) => update(i, { include })}
              />
              <div className="min-w-0 flex-1">
                <Input
                  aria-label={`第 ${i + 1} 条标题`}
                  value={item.title}
                  disabled={!item.include}
                  onChange={(e) => update(i, { title: e.target.value })}
                />
                {item.bodyMd && (
                  <p className="truncate text-xs text-muted-foreground">{summary(item.bodyMd)}</p>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
