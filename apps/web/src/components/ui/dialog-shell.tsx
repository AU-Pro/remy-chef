// 产品动效覆盖 ReUI 默认的 100ms 弹窗动画。Popup 与遮罩在同一时刻结束退场。
import type { CSSProperties } from "react"
import { Dialog as Base } from "@base-ui/react/dialog"
import { spring } from "motion"
import { cn } from "cn"

export type DialogSize = "sm" | "md" | "lg"
const entrance = spring({
  keyframes: [0, 1],
  stiffness: 420,
  damping: 30,
  mass: 0.9,
  restDelta: 0.005,
  restSpeed: 0.1,
}).toString()

export function DialogBackdrop({ className, ...props }: Base.Backdrop.Props) {
  return (
    <Base.Backdrop
      forceRender
      className={cn("dialog-backdrop fixed inset-0 z-50", className)}
      {...props}
    />
  )
}

export function DialogShell({
  alert = false,
  size = "md",
  className,
  style,
  ...props
}: Base.Popup.Props & { alert?: boolean; size?: DialogSize | "default" }) {
  const slot = alert ? "alert-dialog" : "dialog"
  return (
    <Base.Portal data-slot={slot + "-portal"}>
      <DialogBackdrop data-slot={slot + "-overlay"} />
      <Base.Popup
        data-slot={slot + "-content"}
        data-size={size}
        className={cn(
          "dialog-shell fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-hidden border p-4 text-sm text-popover-foreground outline-none data-closed:pointer-events-none",
          alert && "group/alert-dialog-content",
          className,
        )}
        style={
          typeof style === "function"
            ? (state) => ({ "--dialog-spring": entrance, ...style(state) }) as CSSProperties
            : ({ "--dialog-spring": entrance, ...style } as CSSProperties)
        }
        {...props}
      />
    </Base.Portal>
  )
}
