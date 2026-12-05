import {
  Archive,
  ArchiveRestore,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from "lucide-react"
import { cn } from "cn"
import type { MdDraft } from "@remy/shared"
import { act } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Badge } from "@/components/reui/badge"
import { relativeTime, usePrompt } from "@/components/common"
import { deleteDraft, patchDraft } from "./draft-actions"
import { getScratchpad } from "./use-scratchpad"

export type DraftFilter = MdDraft["status"]
export const filterLabels: Record<DraftFilter, string> = {
  active: "进行中",
  converted: "已转换",
  archived: "归档",
}

export function DraftFilterToggle({
  value,
  onChange,
}: {
  value: DraftFilter
  onChange: (v: DraftFilter) => void
}) {
  return (
    <ToggleGroup
      aria-label="草稿筛选"
      size="sm"
      spacing={0}
      variant="outline"
      className="w-full"
      value={[value]}
      onValueChange={(v) => {
        if (v[0]) onChange(v[0] as DraftFilter)
      }}
    >
      {(Object.keys(filterLabels) as DraftFilter[]).map((k) => (
        <ToggleGroupItem key={k} value={k} className="flex-1">
          {filterLabels[k]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

export function useDraftMenu(onDeleted: (id: string) => void) {
  const ask = usePrompt()
  const rename = (d: MdDraft) =>
    act(async () => {
      const v = await ask({
        title: "重命名草稿",
        fields: [{ key: "title", label: "标题", value: d.title }],
      })
      if (!v) return
      const store = getScratchpad()
      store.edit(d.id, { title: v.title })
      await store.flush(d.id)
    })
  const remove = (d: MdDraft) =>
    act(async () => {
      if (
        await ask({
          title: "删除「" + d.title + "」？",
          description: "草稿将被永久删除，已转换出的节点不受影响。归档可随时恢复。",
          confirm: true,
          submit: "删除",
        })
      ) {
        await deleteDraft(d.id)
        onDeleted(d.id)
      }
    })
  return { rename, remove }
}

function Row({
  d,
  current,
  select,
  menu,
}: {
  d: MdDraft
  current: boolean
  select: () => void
  menu: ReturnType<typeof useDraftMenu>
}) {
  const local = d.id.startsWith("local_")
  return (
    <div
      className={cn(
        "group/row relative flex items-start gap-1 rounded-md transition-colors hover:bg-muted dark:hover:bg-muted/50",
        current && "bg-muted dark:bg-muted/50",
      )}
    >
      <button
        type="button"
        aria-current={current ? "true" : undefined}
        onClick={select}
        className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span className="flex min-w-0 items-center gap-1 text-sm">
          {d.pinned && (
            <Pin aria-label="已置顶" className="size-3 shrink-0 text-muted-foreground" />
          )}
          <span className={cn("truncate", current && "font-medium")}>
            {d.title || "未命名草稿"}
          </span>
        </span>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {local ? "未同步" : relativeTime(d.updatedAt)}
          {d.status === "converted" && <Badge variant="success-light">已转换</Badge>}
        </span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={"草稿操作 " + d.title}
              className="mt-1 mr-1 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
            />
          }
        >
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-36">
          <DropdownMenuItem onClick={() => menu.rename(d)}>
            <Pencil />
            重命名
          </DropdownMenuItem>
          {!local && (
            <DropdownMenuItem
              onClick={() => void act(() => patchDraft(d.id, { pinned: !d.pinned }))}
            >
              {d.pinned ? <PinOff /> : <Pin />}
              {d.pinned ? "取消置顶" : "置顶"}
            </DropdownMenuItem>
          )}
          {!local && (
            <DropdownMenuItem
              onClick={() =>
                void act(() =>
                  patchDraft(d.id, {
                    status: d.status === "archived" ? "active" : "archived",
                  }),
                )
              }
            >
              {d.status === "archived" ? <ArchiveRestore /> : <Archive />}
              {d.status === "archived" ? "恢复" : "归档"}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => menu.remove(d)}>
            <Trash2 />
            删除
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export function DraftList({
  drafts,
  activeId,
  filter,
  setFilter,
  select,
  menu,
}: {
  drafts: MdDraft[]
  activeId: string | null
  filter: DraftFilter
  setFilter: (f: DraftFilter) => void
  select: (id: string) => void
  menu: ReturnType<typeof useDraftMenu>
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <DraftFilterToggle value={filter} onChange={setFilter} />
      <ScrollArea className="-mx-1 min-h-0 flex-1">
        <div className="flex flex-col gap-0.5 px-1">
          {drafts.length ? (
            drafts.map((d) => (
              <Row
                key={d.id}
                d={d}
                current={d.id === activeId}
                select={() => select(d.id)}
                menu={menu}
              />
            ))
          ) : (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">
              没有{filterLabels[filter]}的草稿
            </p>
          )}
        </div>
      </ScrollArea>
    </div>
  )
}
