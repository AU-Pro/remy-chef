import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { AlertCircle, Plus, RotateCw } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogHeader,
} from "@/components/ui/dialog"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
} from "@/components/ui/empty"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Alert, AlertTitle, AlertDescription } from "@/components/reui/alert"

export type Option = [value: string, label: string]

export function Field({
  label,
  children,
  className,
}: {
  label: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <label
      className={cn(
        "flex min-w-0 flex-col gap-1.5 text-xs font-medium text-muted-foreground",
        className,
      )}
    >
      {label}
      {children}
    </label>
  )
}

export function OptionSelect({
  value,
  onValueChange,
  options,
  label,
  size = "sm",
  className,
  disabled,
}: {
  value: string
  onValueChange: (value: string) => void
  options: Option[]
  label: string
  size?: "sm" | "default"
  className?: string
  disabled?: boolean
}) {
  return (
    <Select
      items={options.map(([v, l]) => ({ value: v, label: l }))}
      value={value}
      disabled={disabled}
      onValueChange={(v) => {
        if (typeof v === "string") onValueChange(v)
      }}
    >
      <SelectTrigger size={size} aria-label={label} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map(([v, l]) => (
          <SelectItem key={v} value={v}>
            {l}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

type PromptField = {
  key: string
  label: string
  value?: string | null
  swatches?: [value: string, label: string, color: string][]
  options?: Option[]
  long?: boolean
  optional?: boolean
}
type Form = {
  title: string
  description?: string
  fields?: PromptField[]
  submit?: string
  confirm?: boolean
}
type Values = Record<string, string>
type Ask = (form: Form) => Promise<Values | null>
type Pending = Form & { id: number; resolve: (v: Values | null) => void }
const Prompts = createContext<Ask>(async () => null)
export const usePrompt = () => useContext(Prompts)

/** Resolve immediately and show the next form only after the current popup exits. */
export function PromptProvider({ children }: { children: ReactNode }) {
  const [prompt, setPrompt] = useState<Pending | null>(null)
  const [open, setOpen] = useState(false)
  const [values, update] = useState<Values>({})
  const nextId = useRef(0)
  const queue = useRef<Pending[]>([])
  const active = useRef<Pending | null>(null)
  const closing = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (!closing.current) active.current?.resolve(null)
      active.current = null
      for (const pending of queue.current.splice(0)) pending.resolve(null)
    }
  }, [])

  function show(next: Pending | undefined) {
    active.current = next ?? null
    setPrompt(active.current)
    closing.current = false
    if (next) {
      update(Object.fromEntries((next.fields ?? []).map((f) => [f.key, f.value ?? f.swatches?.[0]?.[0] ?? f.options?.[0]?.[0] ?? ""])))
      setOpen(true)
    }
  }
  const ask: Ask = (form) => new Promise((resolve) => {
    if (!mounted.current) return resolve(null)
    const next = { ...form, id: ++nextId.current, resolve }
    if (active.current) queue.current.push(next)
    else show(next)
  })
  const close = (v: Values | null) => {
    if (!prompt || prompt.id !== active.current?.id || closing.current) return
    closing.current = true
    prompt.resolve(v)
    setOpen(false)
  }
  const settle = (isOpen: boolean) => {
    if (!isOpen && closing.current && prompt?.id === active.current?.id)
      show(queue.current.shift())
  }
  const set = (key: string, value: string) =>
    update((old) => ({ ...old, [key]: value }))
  const fields = prompt?.fields?.length ? (
    <div className="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain p-1">
      {prompt.fields.map((f) => f.swatches ? (
        <fieldset key={f.key} role="radiogroup" aria-label={f.label} className="flex items-center gap-3">
          <legend className="mb-2 text-xs font-medium text-muted-foreground">{f.label}</legend>
          {f.swatches.map(([value, label, color]) => (
            <input key={value} name={f.key} type="radio" value={value} aria-label={label} title={label}
              className="card-swatch" style={{ backgroundColor: color }} checked={values[f.key] === value}
              onChange={() => set(f.key, value)} onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  e.currentTarget.form?.requestSubmit()
                }
              }} />
          ))}
        </fieldset>
      ) : (
        <Field key={f.key} label={f.label}>
          {f.options ? (
            <OptionSelect
              label={f.label}
              size="default"
              className="w-full"
              value={values[f.key] ?? ""}
              options={f.options}
              onValueChange={(v) => set(f.key, v)}
            />
          ) : f.long ? (
            <Textarea
              className="h-24 resize-none field-sizing-fixed"
              value={values[f.key] ?? ""}
              required={!f.optional}
              onChange={(e) => set(f.key, e.target.value)}
            />
          ) : (
            <Input
              value={values[f.key] ?? ""}
              required={!f.optional}
              onChange={(e) => set(f.key, e.target.value)}
            />
          )}
        </Field>
      ))}
    </div>
  ) : null
  const valid =
    prompt?.fields?.every((f) => f.optional || values[f.key]?.trim()) ?? true
  return (
    <Prompts.Provider value={ask}>
      {children}
      {prompt?.confirm && <AlertDialog key={prompt.id}
        open={open}
        onOpenChange={(v) => {
          if (!v) close(null)
        }}
        onOpenChangeComplete={settle}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{prompt?.title}</AlertDialogTitle>
            {prompt?.description && (
              <AlertDialogDescription>{prompt.description}</AlertDialogDescription>
            )}
          </AlertDialogHeader>
          {fields}
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={!valid}
              onClick={() => close(values)}
            >
              {prompt?.submit ?? "确认"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>}
      {prompt && !prompt.confirm && <Dialog key={prompt.id}
        open={open}
        onOpenChange={(v) => {
          if (!v) close(null)
        }}
        onOpenChangeComplete={settle}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{prompt?.title}</DialogTitle>
            <DialogDescription>
              {prompt?.description ?? "填写后保存到本机工作台。"}
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex min-h-0 flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault()
              if (valid) close(values)
            }}
          >
            {fields}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => close(null)}
              >
                取消
              </Button>
              <Button disabled={!valid} type="submit">
                {prompt?.submit ?? "保存"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>}
    </Prompts.Provider>
  )
}

export function Loading({
  label = "正在载入",
  className,
}: {
  label?: string
  className?: string
}) {
  return (
    <section
      className={cn("flex min-w-56 flex-col gap-3 p-4", className)}
      role="status"
      aria-live="polite"
      aria-label={label}
      aria-busy
    >
      <Skeleton className="h-5 w-2/5" />
      <Skeleton className="h-16" />
      <Skeleton className="h-12" />
    </section>
  )
}

export function Failure({
  error,
  retry,
}: {
  error: Error
  retry: () => unknown
}) {
  return (
    <Alert variant="destructive" role="status">
      <AlertCircle />
      <AlertTitle>暂时无法载入</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        {error.message}
        <Button type="button" size="sm" variant="outline" onClick={retry}>
          <RotateCw />
          重试
        </Button>
      </AlertDescription>
    </Alert>
  )
}

export function Blank({
  title,
  description,
  action,
  onClick,
  actionClassName,
  actionIcon = <Plus />,
  mascot = true,
  media,
}: {
  title: string
  description: string
  action?: string
  onClick?: () => void
  media?: ReactNode
  actionClassName?: string
  actionIcon?: ReactNode
  mascot?: boolean
}) {
  return (
    <Empty>
      <EmptyHeader>
        {media ? <EmptyMedia>{media}</EmptyMedia> : mascot && (
          <EmptyMedia>
            <img
              src="/brand/remy-mascot-384.png"
              srcSet="/brand/remy-mascot-384.png 1x, /brand/remy-mascot.png 2x"
              className="rh-art object-contain"
              aria-hidden="true" draggable={false}
              width="64"
              height="96"
              alt=""
            />
          </EmptyMedia>
        )}
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {action && onClick && (
        <EmptyContent>
          <Button type="button" size="sm" className={actionClassName} onClick={onClick}>
            {actionIcon}
            {action}
          </Button>
        </EmptyContent>
      )}
    </Empty>
  )
}

export function RemyAvatar({ size }: { size: number }) {
  return <img src="/brand/remy-icon-64.png" srcSet="/brand/remy-icon-64.png 1x, /brand/remy-icon-128.png 2x"
    width={size} height={size} className="rh-art object-contain" alt="" aria-hidden="true" draggable={false} />
}

/** Brand mark shown inside a panel header while that panel occupies the Dock's side. */
export function BrandButton({ onClick }: { onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="收起面板并显示导航"
            onClick={onClick}
          />
        }
      >
        <RemyAvatar size={24} />
      </TooltipTrigger>
      <TooltipContent>收起面板，显示 Remy 导航</TooltipContent>
    </Tooltip>
  )
}

export function Dot() {
  return (
    <span
      aria-hidden
      className="size-1 shrink-0 rounded-full bg-muted-foreground/40"
    />
  )
}

export function relativeTime(iso: string) {
  const diff = (new Date(iso).getTime() - new Date().getTime()) / 1000
  const rtf = new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" })
  const abs = Math.abs(diff)
  if (abs < 60) return "刚刚"
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute")
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour")
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), "day")
  return new Date(iso).toLocaleDateString("zh-CN")
}
