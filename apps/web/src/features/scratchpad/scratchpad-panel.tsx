import { useState } from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { NotebookPen, Plus, Wand2, X } from "lucide-react"
import { act } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  Frame,
  FrameFooter,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { Badge } from "@/components/reui/badge"
import { Blank, BrandButton, Loading, PromptProvider, OptionSelect } from "@/components/common"
import { reveal } from "@/app/motion"
import { modKey } from "@/app/use-hotkeys"
import { useNarrow, useWorkbench } from "@/app/workbench-state"
import { WorkspacePicker } from "@/features/dock/workspace-picker"
import type { SaveState } from "./scratchpad-store"
import { patchDraft } from "./draft-actions"
import { DraftEditor } from "./draft-editor"
import {
  DraftFilterToggle,
  DraftList,
  filterLabels,
  useDraftMenu,
  type DraftFilter,
} from "./draft-list"
import { useScratchpad } from "./use-scratchpad"

const saveLabels: Record<SaveState, string> = {
  saved: "已同步",
  dirty: "已存本机 · 待同步",
  saving: "正在同步…",
  conflict: "有版本冲突",
  offline: "离线 · 已存本机",
  error: "同步失败 · 已存本机",
}

function ScratchpadBody({ loaded }: { loaded: boolean }) {
  const wb = useWorkbench()
  const store = useScratchpad()
  const [filter, setFilter] = useState<DraftFilter>("active")
  const all = store.list()
  const drafts = all.filter((d) => d.status === filter)
  const wanted = store.canonical(wb.scratchpad.activeId)
  const active =
    all.find((d) => d.id === wanted) ?? drafts[0] ?? null
  const menu = useDraftMenu((id) => {
    if (id === active?.id) wb.setActiveDraft(null)
  })
  const state = active ? store.state(active.id) : null
  const create = () =>
    act(async () => {
      const id = await store.create(wb.space === "none" ? null : wb.space)
      setFilter("active")
      wb.setActiveDraft(id)
    })
  const openCount = all.filter((d) => d.status === "active").length
  return (
    <Frame spacing="sm" className="@container size-full min-h-0 bg-float">
      <FrameHeader className="flex-row items-center gap-2">
        {wb.dock.side === "left" && wb.dock.hidden && (
          <BrandButton onClick={() => wb.toggleScratchpad(false)} />
        )}
        <NotebookPen aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <FrameTitle>MD 写入板</FrameTitle>
        <Badge variant="outline" className="tabular-nums">
          {openCount}
        </Badge>
        <span
          role="status"
          aria-live="polite"
          className="min-w-0 truncate text-xs text-muted-foreground"
        >
          {state ? saveLabels[state] : ""}
        </span>
        <span className="ml-auto flex items-center gap-0.5">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="新建草稿"
            onClick={() => void create()}
          >
            <Plus />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="关闭 MD 写入板"
            onClick={() => wb.toggleScratchpad(false)}
          >
            <X />
          </Button>
        </span>
      </FrameHeader>
      <div className="flex min-h-0 flex-1 gap-1">
        <FramePanel fit className="hidden w-44 shrink-0 flex-col @min-[520px]:flex">
          <DraftList
            drafts={drafts}
            activeId={active?.id ?? null}
            filter={filter}
            setFilter={setFilter}
            select={wb.setActiveDraft}
            menu={menu}
          />
        </FramePanel>
        <FramePanel className="flex min-h-0 min-w-0 flex-col gap-3">
          <div className="flex flex-col gap-2 @min-[520px]:hidden">
            <DraftFilterToggle value={filter} onChange={setFilter} />
            {drafts.length > 0 && (
              <OptionSelect
                label="选择草稿"
                className="w-full"
                value={active?.id ?? ""}
                options={drafts.map((d) => [d.id, d.title || "未命名草稿"])}
                onValueChange={wb.setActiveDraft}
              />
            )}
          </div>
          {!loaded && !all.length ? (
            <Loading label="正在读取草稿" />
          ) : active ? (
            <DraftEditor key={active.id} draft={active} />
          ) : (
            <Blank
              mascot={false}
              title={drafts.length ? "选择一篇草稿" : "还没有" + filterLabels[filter] + "的草稿"}
              description="随手写下想法，之后一键转成议题、提案、需求或 Task。"
              action="新建草稿"
              onClick={() => void create()}
            />
          )}
        </FramePanel>
      </div>
      <FrameFooter className="flex-row items-center gap-2">
        {active && !active.id.startsWith("local_") ? (
          <WorkspacePicker
            label="草稿所属工作空间"
            projects={wb.projects}
            value={active.projectId ?? "none"}
            onValueChange={(v) =>
              void act(() =>
                patchDraft(active.id, { projectId: v === "none" ? null : v }),
              )
            }
            className="w-40"
          />
        ) : (
          <span className="text-xs text-muted-foreground">
            <Kbd>{modKey()} J</Kbd> 开关写入板
          </span>
        )}
        <Button
          type="button"
          size="sm"
          className="ml-auto"
          disabled={!active || active.id.startsWith("local_") || state === "conflict"}
          onClick={() => active && wb.setConvertId(active.id)}
        >
          <Wand2 />
          转换为节点
        </Button>
      </FrameFooter>
    </Frame>
  )
}

export function ScratchpadPanel({ loaded }: { loaded: boolean }) {
  const wb = useWorkbench()
  const narrow = useNarrow()
  const reduced = useReducedMotion()
  if (narrow) {
    const layered = Boolean(wb.convertId || wb.prefsOpen)
    return (
      <Sheet
        open={wb.scratchpad.open}
        modal={!layered}
        onOpenChange={(v) => {
          if (!v && layered) return
          wb.toggleScratchpad(v)
        }}
      >
        <SheetContent side="bottom" showCloseButton={false} className="h-[88dvh]">
          <SheetHeader className="sr-only">
            <SheetTitle>MD 写入板</SheetTitle>
            <SheetDescription>草稿会先存在本机，再同步到工作台。</SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 p-2">
            <PromptProvider><ScratchpadBody loaded={loaded} /></PromptProvider>
          </div>
        </SheetContent>
      </Sheet>
    )
  }
  return (
    <AnimatePresence>
      {wb.scratchpad.open && (
        <motion.aside
          key="scratchpad"
          aria-label="MD 写入板"
          className="absolute top-(--panel-top) bottom-3 left-3 z-20 flex w-[clamp(420px,38vw,640px)] max-w-(--panel-max-width)"
          {...reveal(reduced, { x: -8 })}
        >
          <ScratchpadBody loaded={loaded} />
        </motion.aside>
      )}
    </AnimatePresence>
  )
}
