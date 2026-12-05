import { Fragment } from "react"
import type { WorkNode } from "@remy/shared"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"

/** 项目 › 来源议题 › 需求 › 当前节点. Archived ancestors stay visible but cannot be opened. */
export function LineageBreadcrumb({
  projectName,
  trail,
  current,
  open,
}: {
  projectName: string | null
  trail: (WorkNode | null | undefined)[]
  current: string
  open: (n: WorkNode) => void
}) {
  const links = trail.filter((n): n is WorkNode => !!n)
  return (
    <Breadcrumb>
      <BreadcrumbList className="gap-1 text-xs sm:gap-1">
        <BreadcrumbItem className="max-w-28">
          <span className="truncate">{projectName ?? "无项目"}</span>
        </BreadcrumbItem>
        {links.map((n) => (
          <Fragment key={n.id}>
            <BreadcrumbSeparator />
            <BreadcrumbItem className="max-w-40 min-w-0">
              <BreadcrumbLink
                render={
                  <button
                    type="button"
                    disabled={!!n.archivedAt}
                    className="truncate rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:text-muted-foreground"
                    onClick={() => open(n)}
                  />
                }
              >
                {n.title}
                {n.archivedAt ? "（已归档）" : ""}
              </BreadcrumbLink>
            </BreadcrumbItem>
          </Fragment>
        ))}
        <BreadcrumbSeparator />
        <BreadcrumbItem className="max-w-40 min-w-0">
          <BreadcrumbPage className="truncate">{current}</BreadcrumbPage>
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  )
}
