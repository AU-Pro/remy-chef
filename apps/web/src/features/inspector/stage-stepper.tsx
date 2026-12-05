import { Check } from "lucide-react"
import { stageNames, stages, type Process } from "@remy/shared"
import {
  Stepper,
  StepperDescription,
  StepperIndicator,
  StepperItem,
  StepperNav,
  StepperSeparator,
  StepperTitle,
} from "@/components/reui/stepper"

/** Read-only main-line stepper: completed stages show a check, returns are counted per stage. */
export function StageStepper({ d }: { d: Process }) {
  const stage = d.node.stage!
  const current = stages.indexOf(stage) + 1
  const returns = (s: string) =>
    d.history.filter((h) => h.action === "return" && h.fromStage === s).length
  return (
    <Stepper
      orientation="vertical"
      value={stage === "completed" ? stages.length + 1 : current}
      indicators={{ completed: <Check className="size-3.5" /> }}
    >
      <StepperNav>
        {stages.map((s, i) => {
          const back = returns(s)
          const isCurrent = i + 1 === current && stage !== "completed"
          return (
            <StepperItem
              key={s}
              step={i + 1}
              className="relative items-start not-last:flex-1"
            >
              <div className="flex items-start gap-3 pb-5 group-last/step:pb-0">
                <StepperIndicator className="tabular-nums">{i + 1}</StepperIndicator>
                <div className="flex min-w-0 flex-col gap-0.5 pt-0.5">
                  <StepperTitle className="group-data-[state=inactive]/step:text-muted-foreground">
                    {stageNames[s]}
                  </StepperTitle>
                  {(isCurrent || back > 0) && (
                    <StepperDescription className="text-xs tabular-nums">
                      {isCurrent ? `第 ${d.node.roundNo} 轮 · 当前阶段` : ""}
                      {isCurrent && back > 0 ? " · " : ""}
                      {back > 0 ? `退回 ${back} 次` : ""}
                    </StepperDescription>
                  )}
                </div>
              </div>
              {i < stages.length - 1 && (
                <StepperSeparator className="absolute top-7 left-3 m-0 -translate-x-1/2 group-data-[orientation=vertical]/stepper-nav:h-[calc(100%-2rem)] group-data-[state=completed]/step:bg-brand" />
              )}
            </StepperItem>
          )
        })}
      </StepperNav>
    </Stepper>
  )
}
