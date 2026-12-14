import { useQuery } from "@tanstack/react-query"
import type { Canvas, Frame } from "@remy/shared"
import { toast } from "sonner"
import { api, client } from "./api"
import { trackWrite } from "./history"

export const canvasPath = (space: string) => "/canvas?space=" + encodeURIComponent(space)

type Metadata = Pick<Frame, "title" | "styleVariant">
export type FrameEdit = { title: string } | { styleVariant: Frame["styleVariant"] }
type FrameQueue = {
  tail: Promise<void>
  confirmed: Metadata
  latest: Partial<Record<keyof Metadata, FrameEdit>>
}
const queues = new Map<string, FrameQueue>()
const fieldVersions = new Map<string, Record<keyof Metadata, number>>()
const versionOf = (id: string) => fieldVersions.get(id) ?? { title: 0, styleVariant: 0 }
const bumpVersion = (id: string, field: keyof Metadata) => {
  const current = versionOf(id)
  fieldVersions.set(id, { ...current, [field]: current[field] + 1 })
}

function withPendingFrameEdits(space: string, canvas: Canvas): Canvas {
  if (!queues.size) return canvas
  return {
    ...canvas,
    frames: canvas.frames.map((frame) => {
      const queue = queues.get(space + "/" + frame.id)
      return queue ? { ...frame, ...queue.latest.title, ...queue.latest.styleVariant } : frame
    }),
  }
}

// A canvas read or layout response may arrive after a newer frame edit has settled.
function preserveFrameEdits(space: string) {
  const key = [canvasPath(space)]
  const before = new Map(client.getQueryData<Canvas>(key)?.frames.map((frame) => {
    const id = space + "/" + frame.id
    return [frame.id, { frame, version: versionOf(id), ...queues.get(id)?.latest }]
  }))
  return (snapshot: Canvas) => {
    const now = new Map(client.getQueryData<Canvas>(key)?.frames.map((frame) => [frame.id, frame]))
    const frames = snapshot.frames.map((frame) => {
      const start = before.get(frame.id)
      const cached = now.get(frame.id)
      if (!start || !cached) return frame
      const current = versionOf(space + "/" + frame.id)
      return {
        ...frame,
        title: start.title || start.version.title !== current.title || start.frame.title !== cached.title
          ? cached.title : frame.title,
        styleVariant: start.styleVariant || start.version.styleVariant !== current.styleVariant || start.frame.styleVariant !== cached.styleVariant
          ? cached.styleVariant : frame.styleVariant,
      }
    })
    return withPendingFrameEdits(space, { ...snapshot, frames })
  }
}

export function beginLayoutSave(space: string) {
  const merge = preserveFrameEdits(space)
  return (snapshot: Canvas) => client.setQueryData([canvasPath(space)], merge(snapshot))
}

export function canvasQuery(space: string) {
  const path = canvasPath(space)
  return {
    queryKey: [path],
    queryFn: async () => {
      const merge = preserveFrameEdits(space)
      return merge(await api<Canvas>(path))
    },
  }
}

export function useCanvas(space: string, { enabled = true } = {}) {
  return useQuery({ ...canvasQuery(space), enabled })
}

export function saveFrameEdit(space: string, frame: Frame, patch: FrameEdit) {
  const field = "title" in patch ? "title" : "styleVariant"
  const key = [canvasPath(space)]
  const id = space + "/" + frame.id
  const queue: FrameQueue = queues.get(id) ?? {
    tail: Promise.resolve(), confirmed: { title: frame.title, styleVariant: frame.styleVariant }, latest: {},
  }
  queues.set(id, queue)
  bumpVersion(id, field)
  queue.latest[field] = patch
  const update = (changes: Partial<Metadata>, expected?: string) => {
    client.setQueryData<Canvas>(key, (canvas) => canvas && ({
      ...canvas,
      frames: canvas.frames.map((item) =>
        item.id === frame.id && (expected === undefined || item[field] === expected)
          ? { ...item, ...changes } : item),
    }))
  }
  update(patch)
  const save = queue.tail.then(async () => {
    try {
      const saved = await api<Frame>("/frames/" + frame.id, "PATCH", patch, { scope: space })
      const confirmed = field === "title" ? { title: saved.title } : { styleVariant: saved.styleVariant }
      Object.assign(queue.confirmed, confirmed)
      if (queue.latest[field] === patch) update(confirmed)
    } catch (error) {
      if (queue.latest[field] === patch) {
        delete queue.latest[field]
        update({ [field]: queue.confirmed[field] }, "title" in patch ? patch.title : patch.styleVariant)
      }
      toast.error(error instanceof Error ? error.message : "框信息保存失败")
      await client.invalidateQueries({ queryKey: key, exact: true, refetchType: "all" })
    } finally {
      if (queue.latest[field] === patch) delete queue.latest[field]
      if (queue.tail === save) queues.delete(id)
    }
  })
  queue.tail = save
  return trackWrite(space, save)
}
