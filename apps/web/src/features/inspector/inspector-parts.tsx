import type { WorkNode } from "@remy/shared"

export type InspectorProps = {
  id: string
  task: boolean
  close?: () => void
  open?: (n: WorkNode) => void
  /** Present while the inspector occupies the Dock's side: closes it and restores the Dock. */
  brand?: () => void
}
export type InspectorActions = Required<Omit<InspectorProps, "brand">> & {
  brand?: () => void
}

export const noop = () => {}
