import { Suspense, lazy, useLayoutEffect, useRef } from "react"
import {
  animate,
  motion,
  useDragControls,
  useMotionValue,
  useReducedMotion,
} from "motion/react"
import { GripHorizontal, X } from "lucide-react"
import type { Detail } from "@remy/shared"
import { useResource } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Frame, FrameHeader, FrameTitle } from "@/components/reui/frame"
import { Badge } from "@/components/reui/badge"
import { Failure, Loading } from "@/components/common"
import { SPRING, reveal } from "@/app/motion"

const KitchenBoard = lazy(() =>
  import("@/features/board/kitchen-board").then((m) => ({
    default: m.KitchenBoard,
  })),
)

/** Draggable floating board of one requirement's child Tasks; snaps back inside the viewport on release. */
export function RequirementExecutionWindow({
  id,
  insetLeft,
  headerHeight,
  close,
}: {
  id: string
  insetLeft: number
  headerHeight: number
  close: () => void
}) {
  const ref = useRef<HTMLElement>(null)
  const controls = useDragControls()
  const x = useMotionValue(insetLeft)
  const y = useMotionValue(headerHeight)
  const reduced = useReducedMotion()
  const q = useResource<Detail>("/nodes/" + id)
  const clamp = (px: number, py: number) => ({
    x: Math.max(8, Math.min(px, innerWidth - (ref.current?.offsetWidth ?? 0) - 8)),
    y: Math.max(8, Math.min(py, innerHeight - (ref.current?.offsetHeight ?? 0) - 8)),
  })
  useLayoutEffect(() => {
    const update = () => {
      const pos = clamp(x.get(), y.get())
      x.set(pos.x)
      y.set(pos.y)
    }
    const obs = new ResizeObserver(update)
    obs.observe(ref.current!)
    window.addEventListener("resize", update)
    return () => {
      obs.disconnect()
      window.removeEventListener("resize", update)
    }
  }, [])
  const n = q.data?.node
  const done = q.data?.children.filter((c) => c.stage === "completed").length ?? 0
  return (
    <motion.section
      ref={ref}
      aria-label="需求执行浮窗"
      className="absolute top-0 left-0 z-20 flex max-h-[calc(100dvh-16px)] w-[min(760px,calc(100vw-16px))] origin-top-left"
      style={{ x, y }}
      drag
      dragControls={controls}
      dragListener={false}
      dragMomentum={false}
      transition={SPRING}
      onDragEnd={() => {
        const pos = clamp(x.get(), y.get())
        if (reduced) {
          x.set(pos.x)
          y.set(pos.y)
        } else {
          animate(x, pos.x, SPRING)
          animate(y, pos.y, SPRING)
        }
      }}
      {...reveal(reduced, { scale: 0.96 })}
    >
      <Frame variant="inverse" spacing="sm" className="min-h-0 w-full">
        <FrameHeader className="flex-row items-center gap-2">
          <div
            className="flex min-w-0 flex-1 cursor-grab touch-none items-center gap-2 active:cursor-grabbing"
            onPointerDown={(e) => controls.start(e)}
          >
            <GripHorizontal aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <FrameTitle className="truncate">{n?.title ?? "需求执行浮窗"}</FrameTitle>
            {q.data && (
              <Badge variant="outline" className="tabular-nums">
                {done}/{q.data.children.length}
              </Badge>
            )}
          </div>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="关闭执行浮窗"
            onClick={close}
          >
            <X />
          </Button>
        </FrameHeader>
        <div className="flex min-h-0 flex-col overflow-auto px-1 pb-1">
          {q.error ? (
            <Failure error={q.error} retry={q.refetch} />
          ) : n ? (
            <Suspense fallback={<Loading />}>
              <KitchenBoard
                mini={{
                  requirementId: id,
                  filter: n.projectId ?? "none",
                  completed: n.status !== "open" ? n : undefined,
                }}
              />
            </Suspense>
          ) : (
            <Loading />
          )}
        </div>
      </Frame>
    </motion.section>
  )
}
