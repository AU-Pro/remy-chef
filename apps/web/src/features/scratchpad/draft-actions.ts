import type { MdDraft } from "@remy/shared"
import { api, client } from "@/lib/api"
import { DRAFTS_PATH, getScratchpad } from "./use-scratchpad"

const setCache = (fn: (old: MdDraft[]) => MdDraft[]) =>
  client.setQueryData<MdDraft[]>([DRAFTS_PATH], (old) => (old ? fn(old) : old))

/** Metadata edits (pin, archive, workspace) skip revision checks and update only the drafts cache. */
export async function patchDraft(
  id: string,
  body: Partial<Pick<MdDraft, "pinned" | "projectId">> & {
    status?: "active" | "archived"
  },
) {
  const d = await api<MdDraft>("/drafts/" + id, "PATCH", body)
  getScratchpad().replace(d)
  setCache((old) => old.map((x) => (x.id === d.id ? d : x)))
  return d
}

export async function deleteDraft(id: string) {
  if (!id.startsWith("local_")) await api("/drafts/" + id, "DELETE", {})
  getScratchpad().forget(id)
  setCache((old) => old.filter((x) => x.id !== id))
}

export function replaceDraft(d: MdDraft) {
  getScratchpad().replace(d)
  setCache((old) => old.map((x) => (x.id === d.id ? d : x)))
}
