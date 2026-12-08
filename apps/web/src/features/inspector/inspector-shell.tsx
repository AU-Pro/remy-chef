import { motion, useReducedMotion } from "motion/react"
import type { Detail, Process } from "@remy/shared"
import { useResource } from "@/lib/api"
import { Frame, FramePanel } from "@/components/reui/frame"
import { Failure, Loading } from "@/components/common"
import { reveal } from "@/app/motion"
import { TaskProcessCard } from "./task-process-card"
import { NodeEditor } from "./node-editor"
import {
  InspectorHeader,
  noop,
  type InspectorActions,
  type InspectorProps,
} from "./inspector-parts"

export type { InspectorProps } from "./inspector-parts"

export function Inspector(props: InspectorProps) {
  const p: InspectorActions = {
    close: noop,
    open: noop,
    locate: noop,
    mini: noop,
    ...props,
  }
  const q = useResource<Detail | Process>(
    p.task ? "/tasks/" + p.id + "/process" : "/nodes/" + p.id,
  )
  const reduced = useReducedMotion()
  return (
    <motion.aside
      aria-label={p.task ? "Task 详情" : "节点详情"}
      className="inspector absolute top-(--panel-top) right-3 bottom-3 z-20 flex w-[min(440px,calc(100vw-24px))] max-w-(--panel-max-width) flex-col"
      {...reveal(reduced, { x: 8 })}
    >
      <Frame spacing="sm" className="h-full min-h-0 bg-float">
        {q.error ? (
          <>
            <InspectorHeader p={p} badge={null} />
            <FramePanel>
              <Failure error={q.error} retry={q.refetch} />
            </FramePanel>
          </>
        ) : !q.data ? (
          <>
            <InspectorHeader p={p} badge={null} />
            <FramePanel>
              <Loading label="正在打开详情" />
            </FramePanel>
          </>
        ) : "history" in q.data ? (
          <TaskProcessCard d={q.data} p={p} />
        ) : (
          <NodeEditor d={q.data} p={p} />
        )}
      </Frame>
    </motion.aside>
  )
}
