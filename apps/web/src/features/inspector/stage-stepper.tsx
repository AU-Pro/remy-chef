import { Check } from "lucide-react"
import { stageNames, stages, type Process, type Stage } from "@remy/shared"
import { Badge } from "@/components/reui/badge"
import {
  Stepper,
  StepperIndicator,
  StepperItem,
  StepperNav,
  StepperSeparator,
  StepperTitle,
} from "@/components/reui/stepper"

export function StageStepper({ d }: { d: Process }) {
  const { stage, roundNo } = d.mainStream
  const current = stages.indexOf(stage) + 1
  const skipped = new Set<Stage>()
  for (const entry of d.history) {
    if (entry.roundNo !== roundNo || !entry.fromStage) continue
    const from = stages.indexOf(entry.fromStage)
    const to = stages.indexOf(entry.toStage)
    if (to < from) {
      // Undo reopens the rest of the path. Redo records the forward move again.
      for (const step of stages.slice(to)) skipped.delete(step)
    } else {
      for (const step of stages.slice(from + 1, to)) skipped.add(step)
      // A task can be completed directly even while it is awaiting acceptance.
      if (entry.toStage === "completed" && entry.action !== "accept") skipped.add("human_accept")
    }
  }
  return (
    <Stepper
      role="group"
      aria-label="全部执行阶段"
      value={current}
      indicators={{ completed: <Check aria-hidden className="size-3.5" /> }}
    >
      <StepperNav className="grid grid-cols-4 gap-y-4">
        {stages.map((step, i) => {
          const wasSkipped = skipped.has(step)
          return (
            <StepperItem
              key={step}
              step={i + 1}
              completed={stage === "completed" && !wasSkipped}
              {...(wasSkipped && { "data-state": "skipped" })}
              aria-current={stage === step ? "step" : undefined}
              className="relative data-[state=skipped]:text-muted-foreground"
            >
              <div className="flex flex-col items-center gap-1.5">
                {wasSkipped ? (
                  <span className="flex min-h-6 items-center">
                    <Badge variant="outline">跳过</Badge>
                  </span>
                ) : (
                  <StepperIndicator className="tabular-nums">{i + 1}</StepperIndicator>
                )}
                <StepperTitle className="group-data-[state=inactive]/step:text-muted-foreground group-data-[state=active]/step:font-semibold group-data-[state=active]/step:text-primary dark:group-data-[state=active]/step:text-foreground">
                  {stageNames[step]}
                </StepperTitle>
              </div>
              {(i + 1) % 4 !== 0 && (
                <StepperSeparator className="absolute top-2.5 left-[calc(50%+1rem)] w-[calc(100%-2.25rem)] group-data-[state=completed]/step:bg-primary" />
              )}
            </StepperItem>
          )
        })}
      </StepperNav>
    </Stepper>
  )
}
