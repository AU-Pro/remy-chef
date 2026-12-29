import { useSyncExternalStore } from "react"
import {
  MEDIA_MIME_TYPES, MEDIA_MAX_BYTES, MediaUpload,
  type Detail, type MediaUrl, type WorkNode,
} from "@remy/shared"
import { api } from "./api"
import {
  drafts, isNodeComposing, scheduleDraftFlush, whenCompositionEnds,
} from "./drafts"

export type MediaPhase = "uploading" | "waiting_ime" | "done" | "error" | "cancelled"

export type MediaJob = {
  id: string
  nodeId: string
  projectId: string | null
  name: string
  alt: string
  phase: MediaPhase
  message?: string
  url?: MediaUrl
}

type Anchor = { body: string; start: number; end: number }
type EditorMode = "write" | "preview" | "split"
type Bridge = {
  mode: () => EditorMode
  selection: () => { start: number; end: number } | null
  note: (start: number, end: number) => void
}
type Item = MediaJob & {
  file?: File
  controller?: AbortController
  initialBody?: string
  selectionStart: number
  selectionEnd: number
}

const allowedTypes = new Set<string>(MEDIA_MIME_TYPES)
const queues = new Map<string, Item[]>()
const bridges = new Map<string, Bridge>()
const carets = new Map<string, { start: number; end: number }>()
const committed = new Map<string, { body: string; caret: number }>()
const hints = new Set<string>()
const pumping = new Set<string>()
const listeners = new Set<() => void>()
let version = 0
let sequence = 0

const notify = () => {
  version++
  listeners.forEach((fn) => fn())
}
export const mediaVersion = () => version
export const subscribeMedia = (fn: () => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function imageAlt(file: File) {
  const base = file.name.replace(/\.[^.\\/]+$/, "")
  const stripped = base.replace(/[\r\n]+/g, " ").trim()
  const unnamed = !stripped || /^(image|clipboard|blob|screenshot|pasted[- ]?image)$/i.test(stripped)
  const text = unnamed ? "截图" : stripped
  return text.replace(/\\/g, "\\\\").replace(/\[/g, "\\[").replace(/\]/g, "\\]")
}

export function validateImageFile(file: File) {
  if (file.size <= 0) return "图片是空的，无法上传"
  if (file.type && !allowedTypes.has(file.type)) return "只支持 PNG、JPEG、GIF 和 WebP"
  if (file.size > MEDIA_MAX_BYTES) return "图片不能超过 8 MiB"
}

function fallbackMessage(code?: string) {
  if (code === "media_too_large") return "图片不能超过 8 MiB"
  if (code === "unsupported_media_type") return "只支持 PNG、JPEG、GIF 和 WebP"
  if (code === "media_unavailable") return "当前无法保存图片"
  if (code === "forbidden") return "没有上传图片的权限"
  return "图片上传失败"
}

export async function uploadFile(file: File, signal?: AbortSignal) {
  const res = await fetch("/api/media", {
    method: "POST",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
    signal,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    const message = data?.error?.message
    throw Error(typeof message === "string" && message ? message : fallbackMessage(data?.error?.code))
  }
  return MediaUpload.parse(data).url
}

function whenAborted(signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true })
  })
}

function markdownFor(item: Item) {
  return "![" + item.alt + "](" + item.url + ")"
}

function appendMarkdown(body: string, markdown: string) {
  if (!body) return { body: markdown, caret: markdown.length }
  const sep = body.endsWith("\n\n") ? "" : body.endsWith("\n") ? "\n" : "\n\n"
  const next = body + sep + markdown
  return { body: next, caret: next.length }
}

function insertAt(body: string, at: number, markdown: string) {
  const index = Math.max(0, Math.min(at, body.length))
  const next = body.slice(0, index) + markdown + body.slice(index)
  return { body: next, caret: index + markdown.length }
}

function placeMarkdown(item: Item, body: string, markdown: string, mode?: EditorMode) {
  const bridge = bridges.get(item.nodeId)
  const live = bridge?.selection() ?? null
  const previous = committed.get(item.nodeId)
  if (!bridge || mode === "preview") return appendMarkdown(body, markdown)
  const selectionFits = item.selectionStart >= 0
    && item.selectionEnd >= item.selectionStart
    && item.selectionEnd <= body.length
  if (body === item.initialBody && selectionFits) {
    const next = body.slice(0, item.selectionStart) + markdown + body.slice(item.selectionEnd)
    return { body: next, caret: item.selectionStart + markdown.length }
  }
  if (previous && body === previous.body) return insertAt(body, previous.caret, markdown)
  if (live) return insertAt(body, live.start, markdown)
  return appendMarkdown(body, markdown)
}

function placeCaret(nodeId: string, offset: number) {
  carets.set(nodeId, { start: offset, end: offset })
  bridges.get(nodeId)?.note(offset, offset)
}

export function consumeCaret(nodeId: string) {
  const caret = carets.get(nodeId)
  if (!caret) return null
  carets.delete(nodeId)
  return caret
}

export function bindEditorBridge(nodeId: string, bridge: Bridge | null) {
  if (bridge) bridges.set(nodeId, bridge)
  else if (bridges.get(nodeId)) bridges.delete(nodeId)
}

export function insertedImageHint(nodeId: string) {
  return hints.has(nodeId)
}

export function clearInsertedImageHint(nodeId: string) {
  if (!hints.delete(nodeId)) return
  notify()
}

function finish(item: Item, phase: "done" | "cancelled") {
  item.phase = phase
  if (phase === "cancelled") item.controller?.abort()
  delete item.controller
  delete item.file
  delete item.initialBody
  const remaining = uploadsFor(item.nodeId).filter((other) => other !== item)
  if (remaining.length) queues.set(item.nodeId, remaining)
  else queues.delete(item.nodeId)
}

async function runItem(item: Item) {
  const { nodeId } = item
  const signal = item.controller!.signal
  if (!item.url) item.url = await uploadFile(item.file!, signal)
  let fetched: WorkNode | undefined
  // Re-enter after every await. Reopening the editor can replace the draft
  // or start another composition while a request is in flight.
  while (!signal.aborted) {
    const current = drafts.entries.get(nodeId)
    if (current?.snapshot.archivedAt || fetched?.archivedAt)
      throw Error("卡片已归档，图片未插入")
    if (isNodeComposing(nodeId)) {
      item.phase = "waiting_ime"
      notify()
      await Promise.race([whenCompositionEnds(nodeId), whenAborted(signal)])
      continue
    }
    const draft = current ?? (fetched && drafts.receive(fetched))
    if (!draft) {
      item.phase = "uploading"
      const detail = await api<Detail>("/nodes/" + nodeId, "GET", undefined, { signal })
      fetched = detail.node
      continue
    }
    const mode = bridges.get(nodeId)?.mode()
    const placed = placeMarkdown(item, draft.value.bodyMd, markdownFor(item), mode)
    committed.set(nodeId, placed)
    drafts.edit(draft.snapshot, { bodyMd: placed.body }, draft)
    scheduleDraftFlush(nodeId)
    placeCaret(nodeId, placed.caret)
    if (mode === "write") hints.add(nodeId)
    finish(item, "done")
    notify()
    return
  }
}

async function pump(nodeId: string) {
  if (pumping.has(nodeId)) return
  pumping.add(nodeId)
  try {
    for (;;) {
      const item = queues.get(nodeId)?.find((entry) => entry.phase === "uploading")
      if (!item) break
      try {
        await runItem(item)
      } catch (error) {
        if (item.phase === "cancelled") continue
        item.phase = "error"
        item.message = error instanceof Error && error.message ? error.message : "图片上传失败"
        notify()
      }
    }
  } finally {
    pumping.delete(nodeId)
    committed.delete(nodeId)
  }
}

function findItem(id: string) {
  for (const items of queues.values()) {
    const item = items.find((entry) => entry.id === id)
    if (item) return item
  }
}

export function uploadsFor(nodeId: string) {
  return queues.get(nodeId) ?? []
}

export function isNodeUploading(nodeId: string) {
  return uploadsFor(nodeId).some((item) => item.phase === "uploading" || item.phase === "waiting_ime")
}

export function hasNodeUploadErrors(nodeId: string) {
  return uploadsFor(nodeId).some((item) => item.phase === "error")
}

export function waitForNodeUploads(nodeId: string) {
  return new Promise<void>((resolve) => {
    const check = () => {
      if (isNodeUploading(nodeId)) return
      unsubscribe()
      resolve()
    }
    const unsubscribe = subscribeMedia(check)
    check()
  })
}

export function enqueueNodeImages(nodeId: string, projectId: string | null, files: File[], anchor: Anchor) {
  const created: Item[] = files.map((file) => {
    const problem = validateImageFile(file)
    return {
      id: "upload-" + ++sequence,
      nodeId,
      projectId,
      name: file.name || "截图",
      alt: imageAlt(file),
      phase: problem ? "error" : "uploading",
      message: problem,
      file,
      controller: new AbortController(),
      initialBody: anchor.body,
      selectionStart: anchor.start,
      selectionEnd: anchor.end,
    }
  })
  const list = queues.get(nodeId) ?? []
  list.push(...created)
  queues.set(nodeId, list)
  notify()
  void pump(nodeId)
  return created
}

export function retryUpload(id: string) {
  const item = findItem(id)
  if (!item || item.phase !== "error" || !item.file || validateImageFile(item.file)) return
  item.phase = "uploading"
  item.message = undefined
  notify()
  void pump(item.nodeId)
}

export function cancelUpload(id: string) {
  const item = findItem(id)
  if (!item) return
  finish(item, "cancelled")
  notify()
}

export function dismissUpload(id: string) {
  cancelUpload(id)
}

function cancelItems(items: Item[]) {
  if (!items.length) return
  for (const item of items) finish(item, "cancelled")
  notify()
}

export function cancelNodeUploads(nodeId: string) {
  cancelItems(queues.get(nodeId) ?? [])
}

export function cancelProjectUploads(projectId: string) {
  for (const items of queues.values()) {
    cancelItems(items.filter((item) => item.projectId === projectId))
  }
}

export function resetMediaQueues() {
  for (const items of queues.values()) for (const item of items) finish(item, "cancelled")
  queues.clear()
  bridges.clear()
  carets.clear()
  committed.clear()
  hints.clear()
  // An aborted pump still owns its node until its pending request settles.
  notify()
}

export function imageFilesFromTransfer(data: DataTransfer) {
  const listed = [...data.files].filter((file) => !file.type || file.type.startsWith("image/"))
  if (listed.length) return listed
  const fromItems: File[] = []
  for (const item of data.items) {
    if (item.kind !== "file" || (item.type && !item.type.startsWith("image/"))) continue
    const file = item.getAsFile()
    if (file) fromItems.push(file)
  }
  return fromItems
}

export function useNodeUploads(nodeId: string) {
  useSyncExternalStore(subscribeMedia, mediaVersion)
  return uploadsFor(nodeId)
}
