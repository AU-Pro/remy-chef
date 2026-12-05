import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { useWorkbench } from "@/app/workbench-state"
import { PipelineStrip } from "./pipeline-strip"

export const viewTitles = { canvas: "菜单设计台", board: "后厨看板" } as const
const descriptions = {
  canvas: "把议题打磨成需求，再派生 Task",
  board: "按阶段推进每一道 Task",
} as const

export function PipelineHeader() {
  const wb = useWorkbench()
  const scopeName =
    wb.view === "board"
      ? wb.boardFilter === "all"
        ? "全部项目"
        : (wb.boardProject?.name ?? "无项目")
      : (wb.project?.name ?? "无项目")
  return (
    <header className="pointer-events-none flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <Breadcrumb>
          <BreadcrumbList className="gap-1 text-xs sm:gap-1">
            <BreadcrumbItem>Remy</BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem className="max-w-48 truncate">
              {scopeName}
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>{viewTitles[wb.view]}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h1 className="text-xl font-semibold tracking-tight">
            {viewTitles[wb.view]}
          </h1>
          <p className="truncate text-xs text-muted-foreground">
            {descriptions[wb.view]}
          </p>
        </div>
      </div>
      <div className="pointer-events-auto w-fit max-w-full">
        <PipelineStrip />
      </div>
    </header>
  )
}
