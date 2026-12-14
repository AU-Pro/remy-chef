import { useId, type CSSProperties, type ReactNode } from "react"
import {
  ArrowRight, Check, CloudCheck, CloudUpload, Columns2, Eye, FileInput, GitMerge,
  GripVertical, ListChecks, MousePointer2, PenLine, Wand2,
} from "lucide-react"
import { stageNames, stages, type Stage } from "@remy/shared"
import { kindIcons, StageBadge } from "@/components/node-meta"
import { Alert, AlertTitle } from "@/components/reui/alert"
import { Frame, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { ScratchpadArt } from "@/components/scenes/corner-scratchpad"
import { KitchenBoardIcon } from "@/components/scenes/rubber-hose-icons"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Progress } from "@/components/ui/progress"
import { Select, SelectTrigger } from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { laneStyle } from "@/features/board/board-colors"
import "./demo-scenes.css"

const tasks = ["汇总本周反馈", "整理下周行动项"]

// Both states share one grid cell. The resting view shows only the result.
function Change({ at, before, children }: { at: number; before?: ReactNode; children: ReactNode }) {
  return (
    <span className="gd-change" style={{ "--gd-at": `${at}ms` } as CSSProperties}>
      {before && <span className="gd-before">{before}</span>}
      <span className="gd-after">{children}</span>
    </span>
  )
}

function Point({ at, again, children }: { at: number; again?: number; children: ReactNode }) {
  const timing = {
    "--gd-at": `${at}ms`,
    "--gd-again": again && `${again}ms`,
  } as CSSProperties
  return (
    <span className="relative inline-flex">
      {children}
      <span className="gd-pointer" style={timing} data-repeat={!!again}>
        <MousePointer2 className="size-5 fill-foreground text-background" />
      </span>
    </span>
  )
}

function Sticker({ stage, size }: { stage: Stage; size: number }) {
  return (
    <img className="rh-art shrink-0" alt="" width={size} height={size}
      src={`/scenes/stage/${stage}.png`} srcSet={`/scenes/stage/${stage}@2x.png 2x`} />
  )
}

function Notebook() {
  const wire = useId()
  return (
    <FramePanel className="notebook-paper flex min-w-0 flex-col gap-3">
      <svg className="notebook-binding" focusable="false">
        <defs>
          <pattern id={wire} patternUnits="userSpaceOnUse" width="24" height="20">
            <rect x="12" y="12.5" width="6" height="5" rx="2.5" fill="var(--binding-hole)" />
            <path d="M8 10C7 5 8 3 11 3S15 5 15 9V15" fill="none" stroke="var(--binding-wire)"
              strokeWidth="2.5" strokeLinecap="round" />
          </pattern>
        </defs>
        <rect width="100%" height="20" fill={`url(#${wire})`} />
      </svg>
      <div className="flex items-center gap-2">
        <kindIcons.note className="gd-wide" />
        <FrameTitle>周五复盘</FrameTitle>
        <span className="ml-auto text-xs text-muted-foreground">
          <Change at={2900} before={<CloudUpload className="size-4" />}>
            <span className="flex items-center gap-1">
              <CloudCheck className="size-4" /><span className="gd-wide">已同步</span>
            </span>
          </Change>
        </span>
        <ToggleGroup size="sm" variant="outline" spacing={0} value={["write"]}>
          <ToggleGroupItem value="write" aria-label="写作"><PenLine /></ToggleGroupItem>
          <ToggleGroupItem value="preview" aria-label="预览"><Eye /></ToggleGroupItem>
          <ToggleGroupItem value="split" aria-label="分栏"><Columns2 /></ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div className="notebook-writing relative flex-1 overflow-clip pt-[7px] font-mono">
        {tasks.map((title) => (
          <div className="gd-line" key={title}>
            - [ ] {title}
            <span className="gd-pen">
              <img alt="" width="28" height="28" src="/cursors/pencil.png" srcSet="/cursors/pencil@2x.png 2x" />
            </span>
          </div>
        ))}
        <span className="corner-scene gd-sketch" data-corner="scratchpad">
          <svg viewBox="0 0 216 120" width="100%" fill="none" stroke="var(--rh-ink)"
            strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
            <ScratchpadArt />
          </svg>
        </span>
      </div>
      <div className="notebook-footer flex items-center justify-between gap-1 border-t pt-2">
        <Button type="button" size="sm" variant="outline">
          <FileInput className="gd-wide" data-icon="inline-start" />追加 Markdown
        </Button>
        <Point at={3900}>
          <Button type="button" size="sm" className="remy-key-btn"><Wand2 className="gd-wide" />转换为节点</Button>
        </Point>
      </div>
    </FramePanel>
  )
}

function Convert() {
  return (
    <FramePanel className="flex min-w-0 flex-col justify-between gap-3">
      <div className="flex items-center gap-2">
        <Wand2 className="size-4 text-brand" />
        <FrameTitle>转换为节点</FrameTitle>
        <span className="ml-auto text-xs text-muted-foreground">草稿 · 周五复盘</span>
      </div>
      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-2 gap-2">
          {(["proposal", "requirement"] as const).map((kind) => {
            const Icon = kindIcons[kind]
            const name = kind === "proposal" ? "提案" : "需求"
            const idle = <Button type="button" variant="outline" size="sm"><Icon />{name}</Button>
            const selected = (
              <Button type="button" variant="outline" size="sm" className="border-brand bg-brand/5 dark:border-brand dark:bg-brand/10">
                <Icon />{name}<Check className="text-brand" />
              </Button>
            )
            return (
              <Change key={kind} at={1100} before={kind === "proposal" ? selected : idle}>
                {kind === "proposal" ? idle : selected}
              </Change>
            )
          })}
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="secondary" className="flex-1">
            <Change at={1100} before="按结构拆分">需求 + 子 Task</Change>
          </Button>
          <Select><SelectTrigger size="sm">按清单</SelectTrigger></Select>
        </div>
      </div>
      <div className="convert-preview flex flex-col gap-2 p-2">
        {tasks.map((title) => (
          <div className="flex items-center gap-2" key={title}>
            <Checkbox checked readOnly aria-label={"包含 " + title} />{title}
          </div>
        ))}
      </div>
      <div className="gd-generate flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">仅生成勾选条目，整篇草稿随后清空</span>
        <Point at={3600}>
          <Button type="button" size="sm" className="remy-key-btn">
            <Change at={1100} before="生成 2 个提案">生成 1 个需求和 2 个子 Task</Change>
          </Button>
        </Point>
      </div>
    </FramePanel>
  )
}

function Board() {
  return (
    <>
      <FrameHeader>
        <div className="gd-filter flex items-center justify-between gap-2">
          <div className="flex items-center gap-2"><KitchenBoardIcon /><FrameTitle>后厨看板</FrameTitle></div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            按需求聚焦
            <Select>
              <SelectTrigger size="sm" className="text-foreground">
                <Change at={850} before="全览">周五复盘</Change>
              </SelectTrigger>
            </Select>
          </div>
        </div>
      </FrameHeader>
      {tasks.map((title, index) => (
        <FramePanel key={title} className="task-card flex min-w-0 items-center gap-3">
          <Sticker stage="clarify" size={48} />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex items-center justify-between gap-2 font-semibold">
              {index === 0 ? (
                <Point at={2900}>
                  <Change at={1700} before={title}>
                    <span className="text-(--board-tone-primary-title) underline underline-offset-4">{title}</span>
                  </Change>
                </Point>
              ) : title}
              {index === 0 ? (
                <Change at={3100} before={<GripVertical className="ml-auto size-4 text-muted-foreground" />}>
                  <span className="flex items-center gap-1 text-xs font-medium">
                    <ListChecks className="size-4" /><span className="gd-wide">执行阶段</span>
                  </span>
                </Change>
              ) : <GripVertical className="size-4 text-muted-foreground" />}
            </div>
            <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums dark:[--primary:var(--board-tone-primary-title)]">
              <StageBadge stage="clarify" />1/{stages.length}
            </div>
            <Progress value={1} max={stages.length} aria-label="任务进度 澄清" />
          </div>
        </FramePanel>
      ))}
    </>
  )
}

function Execution() {
  const advance = 3100
  const testing = stages.indexOf("testing") + 1
  const acceptance = stages.indexOf("human_accept") + 1
  return (
    <FramePanel className="flex min-w-0 flex-col justify-between gap-3">
      <div className="flex items-center gap-2">
        <kindIcons.task className="gd-wide" />
        <FrameTitle>{tasks[0]}</FrameTitle>
        <ListChecks className="ml-auto size-4" />执行阶段
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-1 text-xs tabular-nums dark:[--primary:var(--board-tone-primary-title)]">
          <span className="flex items-center gap-1"><StageBadge stage="testing" />{testing}/{stages.length}</span>
          <ArrowRight className="size-4 text-muted-foreground" />
          <Change at={advance}>
            <span className="flex items-center gap-1"><StageBadge stage="human_accept" />{acceptance}/{stages.length}</span>
          </Change>
        </div>
        <Change at={advance} before={<Progress value={testing} max={stages.length} aria-label={stageNames.testing} />}>
          <Progress value={acceptance} max={stages.length} aria-label={stageNames.human_accept} />
        </Change>
      </div>
      <div className="grid grid-cols-4 gap-y-2 text-xs">
        {stages.map((stage) => (
          <div className="flex flex-col items-center gap-1" key={stage}>
            <Sticker stage={stage} size={32} />
            {stage === "testing" || stage === "human_accept" ? (
              <Change at={advance} before={stage === "testing" ? <strong>{stageNames[stage]}</strong> : stageNames[stage]}>
                {stage === "human_accept" ? <strong>{stageNames[stage]}</strong> : stageNames[stage]}
              </Change>
            ) : stageNames[stage]}
          </div>
        ))}
      </div>
      <div className="flex justify-center">
        <Point at={advance - 100}>
          <Button type="button" size="sm">推进至人工验收<ArrowRight data-icon="inline-end" /></Button>
        </Point>
      </div>
    </FramePanel>
  )
}

function Finish({ requirement }: { requirement: boolean }) {
  return (
    <FramePanel className="flex min-w-0 flex-col justify-between gap-3">
      <div className="flex items-center gap-2">
        <kindIcons.requirement />
        <FrameTitle>周五复盘</FrameTitle>
        {requirement ? (
          <span className="ml-auto flex items-center gap-1"><GitMerge className="size-4" />来源与子 Task</span>
        ) : (
          <span className="ml-auto text-xs text-muted-foreground">分别验收两项 Task</span>
        )}
      </div>
      <div className="flex flex-col gap-2">
        {requirement && (
          <>
            <div className="flex justify-between text-xs text-muted-foreground tabular-nums">子 Task<span>2/2</span></div>
            <Progress value={2} max={2} aria-label="子 Task 完成度" />
          </>
        )}
        {tasks.map((title, index) => (
          <div key={title} className="flex items-center gap-2">
            <kindIcons.task />
            <span className="flex-1">{title}</span>
            {requirement ? <StageBadge stage="completed" /> : (
              <Change at={index === 0 ? 2100 : 3900} before={<StageBadge stage="human_accept" />}>
                <StageBadge stage="completed" />
              </Change>
            )}
          </div>
        ))}
      </div>
      <div className="flex items-center justify-center gap-2">
        <Button type="button" size="sm" variant="outline">
          {!requirement && <Check />}{requirement ? "完结需求" : "人工验收"}
        </Button>
        <ArrowRight className="size-4 text-muted-foreground" />
        <Change at={1100}>
          <Point at={requirement ? 3200 : 2000} again={requirement ? undefined : 3800}>
            <Button type="button" size="sm">{requirement ? "确认完结" : "验收通过"}</Button>
          </Point>
        </Change>
      </div>
      <Change at={requirement ? 3300 : 3900} before={
        <span className="flex flex-col gap-0.5 text-center font-medium">
          {!requirement && <Change at={2100} before={tasks[0]}>{tasks[1]}</Change>}
          {requirement ? "完结需求及其来源？" : "确认通过人工验收？"}
        </span>
      }>
        <Alert variant="success">
          <Check />
          <AlertTitle>{requirement ? "周五复盘已完结" : "全部子 Task 已完成"}</AlertTitle>
        </Alert>
      </Change>
    </FramePanel>
  )
}

export function DemoScene({ step, animated, playing }: { step: number; animated: boolean; playing: boolean }) {
  return (
    <div className="guide-demo-scene grid min-w-0 text-sm text-foreground" aria-hidden="true" inert
      data-scene-static={!animated} data-scene-playing={animated && playing}>
      <Frame spacing="sm" variant={step === 1 ? "ghost" : "default"} className="min-w-0"
        style={step === 3 ? laneStyle("muted") : undefined}>
        {step === 1 && <Notebook />}
        {step === 2 && <Convert />}
        {step === 3 && <Board />}
        {step === 4 && <Execution />}
        {step === 5 && <Finish requirement={false} />}
        {step === 6 && <Finish requirement />}
      </Frame>
    </div>
  )
}
