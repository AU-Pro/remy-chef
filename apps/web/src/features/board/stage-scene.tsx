import { useCallback, useEffect, useState, type CSSProperties } from "react"
import type { Stage } from "@remy/shared"
import { Scene, useMotionAllowed } from "@/components/scenes/scene"

export function scenePhase(taskId: string) {
  let hash = 2166136261
  for (const char of taskId) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0
  return hash % 3001
}
const completed = new Set<string>()

// The accents follow the silhouette of each prop in the same 50 × 50 view box.
const accents: Record<Stage, string> = {
  clarify: "M8 18 3 16 M12 13 8 8 M39 12 43 8",
  plan: "m2 14 3 3 6-8 M37 5l3-3 M41 9l5-2",
  review_plan: "M7 32 3 31 M8 37 2 39 M43 32l4-2 M43 37l5 2",
  coding: "M6 14c-5-4 3-5 0-9 M12 7l1-4 M42 16l4-4",
  review: "M6 16c-5-5 4-6 0-11 M14 9c-3-3 2-4 0-7",
  testing: "M4 20 1 17 M38 5l3-3 M43 10l5-2",
  human_accept: "M4 27H1 M8 32l-5 2 M45 28l4-1 M43 32l4 2",
  completed: "m6 14 1.5-4L12 9 7.5 7.5 6 3 4.5 7.5 1 9l3.5 1Z M43 8l2-4 M45 11l4-1",
}

export function StageScene({ taskId, stage, stageVersion, paused = false, laneColor }: {
  taskId: string; stage: Stage; stageVersion: number | null; paused?: boolean; laneColor?: string | null
}) {
  const phase = scenePhase(taskId)
  const key = taskId + "/" + stageVersion
  const [flash, setFlash] = useState<string | null>(null)
  const motionAllowed = useMotionAllowed()
  useEffect(() => {
    if (paused || !motionAllowed) setFlash(null)
  }, [paused, motionAllowed])
  const visible = useCallback(() => {
    if (stage !== "completed" || completed.has(key)) return
    completed.add(key)
    try {
      if (sessionStorage.getItem("remy.star." + key)) return
      sessionStorage.setItem("remy.star." + key, "1")
    } catch {
      // The in-memory set still records the flash when storage is restricted.
    }
    setFlash(key)
  }, [key, stage])
  const path = "/scenes/stage/" + stage
  return (
    <Scene className="stage-art rh-art" data-stage={stage} paused={paused} onVisible={visible}
      style={{ "--scene-phase": -phase + "ms", "--stage-tone": `var(--board-tone-${laneColor ?? "muted"}-title)` } as CSSProperties}>
      <span className="stage-shadow" />
      <span className="stage-lift">
        <img className="stage-prop" src={path + ".png"} srcSet={path + ".png 2x, " + path + "@2x.png 3x"}
          width={50} height={50} loading="lazy" decoding="async" alt="" aria-hidden="true" draggable={false} />
      </span>
      <svg viewBox="0 0 50 50" className="stage-accents" aria-hidden="true" focusable="false">
        <path d={accents[stage]} fill="none" stroke="var(--stage-tone)" strokeWidth="1.7"
          strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {stage === "human_accept" && (
        <svg viewBox="0 0 50 50" className="serving-rays" aria-hidden="true" focusable="false">
          <path d="m5 18-3-3m10-4-2-4m27 4 3-4m4 12 4-2" fill="none" stroke="var(--rh-mustard)" strokeWidth="2" strokeLinecap="round" />
        </svg>
      )}
      {stage === "completed" && flash === key && (
        <svg viewBox="0 0 50 50" aria-hidden="true" focusable="false">
          <path className="completion-star" d="m37 5 2 5 5 2-5 2-2 5-2-5-5-2 5-2Z"
            fill="var(--rh-mustard)" onAnimationEnd={() => setFlash(null)} />
        </svg>
      )}
    </Scene>
  )
}
