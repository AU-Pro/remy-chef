import { useId, useLayoutEffect, useRef, useState, type FocusEvent } from "react"
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw, X } from "lucide-react"
import { useReducedMotion } from "motion/react"
import { RemyAvatar } from "@/components/common"
import {
  Stepper,
  StepperIndicator,
  StepperItem,
  StepperNav,
  StepperSeparator,
  StepperTitle,
  StepperTrigger,
} from "@/components/reui/stepper"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { DemoScene } from "./demo-scenes"

const steps = [
  { step: 1, name: "写草稿", action: ["在「草稿簿」写下两件事，", "点「转换为节点」。"] },
  { step: 2, name: "拆任务", action: ["选「需求」和「需求 + 子 Task」，", "按清单拆分。"] },
  { step: 3, name: "找任务", action: ["在「后厨看板」聚焦「周五复盘」，", "点卡片上的「执行日志」。"] },
  { step: 4, name: "推进", action: ["在「执行阶段」逐步推进，", "测试后点「推进至人工验收」。"] },
  { step: 5, name: "验收", action: ["逐项检查，符合要求就点「人工验收」，", "再点「验收通过」。"] },
  { step: 6, name: "完结", action: ["回到需求，查看「来源与子 Task」。", "看到 2/2 后，点「完结需求」并确认。"] },
] as const
const stepDuration = 5000
type Playback = "playing" | "paused" | "manual" | "finished"

function DemoPlayer({ open }: { open: boolean }) {
  const id = useId()
  const reduced = useReducedMotion()
  const [step, setStep] = useState(1)
  const [playback, setPlayback] = useState<Playback>(reduced ? "manual" : "playing")
  const remaining = useRef(stepDuration)
  const deadline = useRef(0)
  const playing = open && playback === "playing"
  const animated = !reduced && (playback === "playing" || playback === "paused")
  const finished = playback === "finished"

  useLayoutEffect(() => {
    if (!playing) return
    deadline.current = performance.now() + remaining.current
    const timer = window.setTimeout(() => {
      remaining.current = stepDuration
      if (step === steps.length) setPlayback("finished")
      else setStep(step + 1)
    }, remaining.current)
    return () => window.clearTimeout(timer)
  }, [step, playing])

  function selectStep(value: number) {
    remaining.current = stepDuration
    setStep(value)
    setPlayback("manual")
  }

  function pause() {
    remaining.current = deadline.current - performance.now()
    setPlayback("paused")
  }

  function play() {
    if (finished) setStep(1)
    setPlayback("playing")
  }

  function pauseOnKeyboardFocus(event: FocusEvent<HTMLElement>) {
    if (playing && event.target.matches(":focus-visible")) pause()
  }

  return (
    <>
      <Stepper value={step} onValueChange={selectStep} aria-label="演示步骤" className="shrink-0"
        onFocus={pauseOnKeyboardFocus}>
        <StepperNav className="grid grid-cols-6">
          {steps.map(({ step: number, name }) => (
            <StepperItem key={number} step={number} className="relative">
              <StepperTrigger type="button" id={id + "-tab-" + number} aria-controls={id + "-panel-" + number}
                aria-label={`第 ${number} 步 ${name}`} className="flex-col gap-2">
                <StepperIndicator className="tabular-nums data-[state=active]:ring-2 data-[state=active]:ring-ring/40">
                  {number}
                </StepperIndicator>
                <StepperTitle className="hidden group-data-[state=inactive]/step:text-muted-foreground group-data-[state=active]/step:font-semibold sm:block">
                  {name}
                </StepperTitle>
              </StepperTrigger>
              {number < steps.length && (
                <StepperSeparator className="absolute top-2.5 left-[calc(50%+1rem)] w-[calc(100%-2.25rem)] group-data-[state=completed]/step:bg-primary" />
              )}
            </StepperItem>
          ))}
        </StepperNav>
      </Stepper>
      {steps.map(({ step: number, action }) => (
        <div key={number} role="tabpanel" id={id + "-panel-" + number} aria-labelledby={id + "-tab-" + number}
          hidden={step !== number} tabIndex={0} onFocus={pauseOnKeyboardFocus}
          className="min-h-0 overflow-y-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {step === number && (
            <div className="guide-demo-step flex flex-col gap-3">
              <p className="min-h-[2lh] text-sm leading-6 sm:min-h-0">
                {action.map((phrase) => <span key={phrase} className="inline-block">{phrase}</span>)}
              </p>
              <DemoScene key={animated ? "animation" : "result"} step={number} animated={animated} playing={playing} />
            </div>
          )}
        </div>
      ))}
      <DialogFooter className="flex-row items-center justify-between sm:justify-between">
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" onClick={playing ? pause : play}>
            {playing ? <Pause aria-hidden /> : finished ? <RotateCcw aria-hidden /> : <Play aria-hidden />}
            {playing ? "暂停" : finished ? "重播" : "播放"}
          </Button>
          <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums" role="status">
            {step} / {steps.length}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="outline" disabled={step === 1} onClick={() => selectStep(step - 1)}>
            <ChevronLeft aria-hidden className="hidden min-[24rem]:block" /> 上一步
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={step === steps.length} onClick={() => selectStep(step + 1)}>
            下一步 <ChevronRight aria-hidden className="hidden min-[24rem]:block" />
          </Button>
        </div>
      </DialogFooter>
    </>
  )
}

export function GuideDemo({ open, session, trigger, onClose }: {
  open: boolean
  session: number
  trigger: HTMLElement | null
  onClose: () => void
}) {
  const closeButton = useRef<HTMLButtonElement>(null)
  return (
    <Dialog open={open} onOpenChange={(shown) => { if (!shown) onClose() }}>
      <DialogContent size="lg" showCloseButton={false} initialFocus={closeButton} finalFocus={() => trigger}>
        <DialogHeader className="flex-row items-center">
          <RemyAvatar size={28} />
          <DialogTitle className="flex items-center gap-2 tracking-tight">
            周五复盘 <span className="text-sm text-muted-foreground">操作演示</span>
          </DialogTitle>
          <DialogClose ref={closeButton} aria-label="关闭演示"
            render={<Button type="button" size="icon-sm" variant="ghost" className="ml-auto" />}>
            <X aria-hidden />
          </DialogClose>
        </DialogHeader>
        <DemoPlayer key={session} open={open} />
      </DialogContent>
    </Dialog>
  )
}
