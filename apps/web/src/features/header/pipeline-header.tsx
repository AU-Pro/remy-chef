import { useLayoutEffect, useRef, type ReactNode } from "react"
import { ChevronRight } from "lucide-react"
import { useWorkbench } from "@/app/workbench-state"
import { PipelineStrip } from "./pipeline-strip"

export const viewTitles = { canvas: "菜品设计台", board: "后厨看板" } as const
const descriptions = { canvas: "把议题打磨成需求，再派生 Task", board: "按阶段推进每一道 Task" }

export function PipelineHeader({ sceneSlot }: { sceneSlot?: ReactNode }) {
  const wb = useWorkbench()
  const header = useRef<HTMLElement>(null)
  const scene = useRef<HTMLDivElement>(null)
  const hasScene = sceneSlot != null && sceneSlot !== false
  const scope =
    wb.view === "board"
      ? wb.boardFilter === "all"
        ? "全部项目"
        : wb.boardProject?.name
      : wb.project?.name

  useLayoutEffect(() => {
    const el = header.current!
    const parts = [el, ...(hasScene && scene.current ? [scene.current, ...scene.current.children] : [])]
    const sync = () =>
      wb.setHeaderHeight(
        Math.ceil(Math.max(...parts.map((part) => part.getBoundingClientRect().bottom))) + 12,
      )
    const observer = new ResizeObserver(sync)
    parts.forEach((part) => observer.observe(part))
    sync()
    return () => observer.disconnect()
  }, [hasScene, sceneSlot, wb.setHeaderHeight])

  return (
    <header ref={header} className="pipeline-header">
      <div className="flex h-full items-center gap-3 px-3">
        {hasScene && (
          <div ref={scene} className="relative z-10 shrink-0 self-start">
            {sceneSlot}
          </div>
        )}
        <div
          title={descriptions[wb.view]}
          className="flex shrink-0 items-center gap-2 whitespace-nowrap"
        >
          <img src="/brand/remy-icon.png" width="32" height="32" alt="" />
          <span className="pipeline-prefix flex items-center gap-1 text-xs text-muted-foreground">
            Remy <ChevronRight className="size-3" />{" "}
            <span className="max-w-32 truncate">{scope ?? "无项目"}</span>{" "}
            <ChevronRight className="size-3" />
          </span>
          <h1 className="text-[15px] font-semibold tracking-tight">{viewTitles[wb.view]}</h1>
        </div>
        <PipelineStrip />
      </div>
    </header>
  )
}
