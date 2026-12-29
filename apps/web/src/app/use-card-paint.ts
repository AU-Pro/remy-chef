import { useSyncExternalStore } from "react"
import { useMutation } from "@tanstack/react-query"
import { toast } from "sonner"
import type { CardScheme, Project, WorkNode } from "@remy/shared"
import { sameScheme, safeCardColor, safeCardWash } from "@/components/card-colors"
import { client, write } from "@/lib/api"

export type BrushSession = {
  sessionId: string
  sourceId: string
  sourceTitle: string
  sourceProjectId: string | null
  scheme: CardScheme
}

type PaintState = {
  clipboard: CardScheme | null
  brush: BrushSession | null
  pendingTargetIds: ReadonlySet<string>
  singleShotPending: boolean
}

const listeners = new Set<() => void>()
const emptyPending: ReadonlySet<string> = new Set()
let state: PaintState = { clipboard: null, brush: null, pendingTargetIds: emptyPending, singleShotPending: false }
let sessionSeq = 0

function emit() {
  for (const listener of listeners) listener()
}

function setState(patch: Partial<PaintState>) {
  state = { ...state, ...patch }
  emit()
}

function setPending(targetId: string, pending: boolean) {
  const next = new Set(state.pendingTargetIds)
  if (pending) next.add(targetId)
  else next.delete(targetId)
  setState({ pendingTargetIds: next })
}

export function getPaintState() {
  return state
}

export function subscribePaint(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function usePaintState() {
  return useSyncExternalStore(subscribePaint, getPaintState, getPaintState)
}

export function schemeOf(node: CardScheme): CardScheme {
  return {
    cardColor: safeCardColor(node.cardColor),
    cardWash: safeCardWash(node.cardWash),
  }
}

export function copyCardScheme(node: CardScheme) {
  setState({ clipboard: schemeOf(node) })
}

export function startBrush(node: Pick<WorkNode, "id" | "title" | "projectId" | "cardColor" | "cardWash">) {
  sessionSeq += 1
  setState({
    brush: {
      sessionId: "paint-" + sessionSeq,
      sourceId: node.id,
      sourceTitle: node.title,
      sourceProjectId: node.projectId ?? null,
      scheme: schemeOf(node),
    },
    pendingTargetIds: emptyPending,
    singleShotPending: false,
  })
}

export function exitBrush(sessionId?: string) {
  if (sessionId && state.brush?.sessionId !== sessionId) return
  setState({ brush: null, pendingTargetIds: emptyPending, singleShotPending: false })
}

export function cancelBrush() {
  exitBrush()
}

export function cardColorKey(targetId: string) {
  return ["cardColor", targetId] as const
}

export async function writeCardScheme(
  targetId: string,
  payload: Partial<CardScheme>,
  historyScope?: string,
) {
  const mutationKey = cardColorKey(targetId)
  if (client.isMutating({ mutationKey })) throw Error("正在保存卡片配色")
  return client.getMutationCache().build(client, {
    mutationKey: [...mutationKey],
    mutationFn: () => write("/nodes/" + targetId, "PATCH", payload, historyScope),
  }).execute(payload)
}

export function useCardSchemeMutation(targetId: string, historyScope?: string) {
  const mutationKey = cardColorKey(targetId)
  return useMutation({
    mutationKey: [...mutationKey],
    mutationFn: (payload: Partial<CardScheme>) =>
      write("/nodes/" + targetId, "PATCH", payload, historyScope),
    onError: (error) => toast.error(error.message),
  })
}

export async function applyBrush(
  target: Pick<WorkNode, "id" | "cardColor" | "cardWash">,
  historyScope: string | undefined,
  options?: { shift?: boolean },
) {
  const brush = state.brush
  if (!brush) return false
  const sessionId = brush.sessionId
  const continuous = !!options?.shift
  if (target.id === brush.sourceId || sameScheme(target, brush.scheme)) {
    toast.message("配色相同，已跳过")
    if (!continuous) exitBrush(sessionId)
    return false
  }
  if (!continuous && state.singleShotPending) return false
  if (state.pendingTargetIds.has(target.id) || client.isMutating({ mutationKey: cardColorKey(target.id) })) {
    toast.error("这张卡片正在保存配色，请稍后再试")
    return false
  }
  if (!continuous) setState({ singleShotPending: true })
  setPending(target.id, true)
  try {
    await writeCardScheme(target.id, brush.scheme, historyScope)
    if (state.brush?.sessionId !== sessionId) return true
    if (!continuous) exitBrush(sessionId)
    else setPending(target.id, false)
    return true
  } catch (error) {
    if (state.brush?.sessionId === sessionId) {
      setPending(target.id, false)
      if (!continuous) setState({ singleShotPending: false })
    }
    toast.error(error instanceof Error ? error.message : "刷色失败，请重试")
    return false
  }
}

export function projectMapOf(projects: Project[]) {
  return new Map(projects.map((project) => [project.id, project]))
}

function onBrushEscape(event: KeyboardEvent) {
  if (!state.brush) return
  if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  event.stopImmediatePropagation()
  cancelBrush()
}

if (typeof window !== "undefined") {
  window.addEventListener("keydown", onBrushEscape, true)
}
