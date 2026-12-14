import { Check } from "lucide-react"
import { stageNames, stages, type Process } from "@remy/shared"
import {
  Stepper,
  StepperIndicator,
  StepperItem,
  StepperNav,
  StepperSeparator,
  StepperTitle,
} from "@/components/reui/stepper"

/** The main stream can only advance one step at a time. The overview is read-only. */
export function StageStepper({ d }: { d: Process }) {
  const { stage } = d.mainStream
  const current = stages.indexOf(stage) + 1
  return (
    <Stepper
      role="group"
      aria-label="全部执行阶段"
      value={current}
      indicators={{ completed: <Check aria-hidden className="size-3.5" /> }}
    >
      <StepperNav className="grid grid-cols-4 gap-y-4">
        {stages.map((step, i) => (
          <StepperItem key={step} step={i + 1} completed={stage === "completed"}
            aria-current={stage === step ? "step" : undefined} className="relative">
            <div className="flex flex-col items-center gap-1.5">
              <StepperIndicator className="tabular-nums">{i + 1}</StepperIndicator>
              <StepperTitle className="group-data-[state=inactive]/step:text-muted-foreground group-data-[state=active]/step:font-semibold group-data-[state=active]/step:text-primary dark:group-data-[state=active]/step:text-foreground">
                {stageNames[step]}
              </StepperTitle>
            </div>
            {(i + 1) % 4 !== 0 && (
              <StepperSeparator className="absolute top-2.5 left-[calc(50%+1rem)] w-[calc(100%-2.25rem)] group-data-[state=completed]/step:bg-primary" />
            )}
          </StepperItem>
        ))}
      </StepperNav>
    </Stepper>
  )
}
