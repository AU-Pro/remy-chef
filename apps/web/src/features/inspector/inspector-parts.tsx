import type { ReactNode } from "react"
import { LocateFixed, X } from "lucide-react"
import type { WorkNode } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { FrameHeader } from "@/components/reui/frame"
import { BrandButton } from "@/components/common"

export type InspectorProps = {
  id: string
  task: boolean
  close?: () => void
  open?: (n: WorkNode) => void
  locate?: (n: WorkNode) => void
  mini?: (id: string) => void
  /** Present while the inspector occupies the Dock's side: closes it and restores the Dock. */
  brand?: () => void
}
export type InspectorActions = Required<Omit<InspectorProps, "brand">> & {
  brand?: () => void
}

export const noop = () => {}

export function InspectorHeader({
  p,
  badge,
  node,
  children,
}: {
  p: InspectorActions
  badge: ReactNode
  node?: WorkNode
  children?: ReactNode
}) {
  return (
    <FrameHeader className="gap-2">
      <div className="flex items-center gap-1.5">
        {p.brand && <BrandButton onClick={p.brand} />}
        {badge}
        <span className="ml-auto flex items-center gap-0.5">
          {node && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => p.locate(node)}
            >
              <LocateFixed />
              定位菜品设计台
            </Button>
          )}
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="关闭详情"
            onClick={p.close}
          >
            <X />
          </Button>
        </span>
      </div>
      {children}
    </FrameHeader>
  )
}

export function InspectorTitle({ title, meta }: { title: string; meta?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <h2 className="text-base leading-snug font-semibold tracking-tight">
        {title || "未命名"}
      </h2>
      {meta && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {meta}
        </div>
      )}
    </div>
  )
}

export function Scroll({ children }: { children: ReactNode }) {
  return (
    <ScrollArea className="-mr-2 min-h-0 flex-1">
      <div className="flex flex-col gap-4 pr-3 pb-1">{children}</div>
    </ScrollArea>
  )
}

