import { BaseEdge, getSmoothStepPath, type EdgeProps } from "@xyflow/react"
import type { Edge, WorkNode } from "@remy/shared"

export function isExecuting(n: Pick<WorkNode, "nodeKind" | "status" | "archivedAt" | "stage">) {
  return n.nodeKind === "task" && n.status === "open" && !n.archivedAt &&
    (n.stage === "coding" || n.stage === "review" || n.stage === "testing")
}
export function edgeFlows(edge: Edge, selected: boolean, executing: Set<string>) {
  return selected || (edge.relation === "derive" && executing.has(edge.targetNodeId))
}
export function KitchenEdge(props: EdgeProps) {
  const [path] = getSmoothStepPath(props)
  return <>
    <BaseEdge id={props.id} path={path} style={props.style} markerStart={props.markerStart} markerEnd={props.markerEnd}
      interactionWidth={props.interactionWidth} />
    {props.data?.flowing && <path className="kitchen-edge-flow" d={path} aria-hidden="true" focusable="false"/>}
  </>
}
