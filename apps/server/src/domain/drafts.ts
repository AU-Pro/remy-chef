import { CARD_ROW_HEIGHT, CARD_WIDTH } from "@remy/shared"
import type * as S from "@remy/shared"
import type { z } from "zod"
import { now, patch, rows, run, type DB, type Value } from "../db"
import { createFrame } from "./layout"
import {
  allNodes,
  conflict,
  event,
  inActiveProject,
  missing,
  node,
  nodeRef,
  project,
  stale,
  type Context,
} from "./model"
import { createNode, derive } from "./nodes"

type DraftRow = Omit<S.MdDraft, "links" | "pinned"> & {
  pinned: number
  convertedNodeIdsJson: string
}

function readDrafts(db: DB, where: string, ...params: Value[]): S.MdDraft[] {
  const drafts = rows<DraftRow>(
    db,
    `SELECT d.*,p.name AS project_name FROM md_drafts d LEFT JOIN projects p ON p.id=d.project_id
     WHERE p.archived_at IS NULL AND ${where} ORDER BY d.pinned DESC,d.updated_at DESC,d.rowid DESC`,
    ...params,
  ).map(({ convertedNodeIdsJson, pinned, ...row }) => ({
    row: { ...row, pinned: Boolean(pinned) },
    ids: JSON.parse(convertedNodeIdsJson) as string[],
  }))
  const ids = [...new Set(drafts.flatMap((draft) => draft.ids))]
  const linkedNodes = new Map(
    allNodes(
      db,
      "n.id IN (SELECT value FROM json_each(?))",
      JSON.stringify(ids),
    ).map((n) => [n.id, nodeRef(n)]),
  )
  return drafts.map(({ row, ids }) => ({
    ...row,
    links: ids.map((id) => {
      const ref = linkedNodes.get(id)
      return ref
        ? { ...ref, exists: true }
        : {
            id,
            title: "节点已移除",
            nodeKind: "note",
            archived: false,
            stage: null,
            exists: false,
          }
    }),
  }))
}

export function listDrafts(
  db: DB,
  status: S.MdDraft["status"] | "open" | "all" = "open",
) {
  if (status === "all") return readDrafts(db, "1")
  if (status === "open") return readDrafts(db, "d.status IN ('active','converted')")
  return readDrafts(db, "d.status=?", status)
}

export function getDraft(db: DB, id: string): S.MdDraft {
  return readDrafts(db, "d.id=?", id)[0] ?? missing("草稿不存在")
}

export function createDraft(c: Context, v: z.infer<typeof S.draftCreate>) {
  if (v.projectId) project(c.db, v.projectId)
  const id = c.newId("draft")
  run(
    c.db,
    "INSERT INTO md_drafts(id,title,body_md,project_id) VALUES(?,?,?,?)",
    id,
    v.title,
    v.bodyMd,
    v.projectId,
  )
  return getDraft(c.db, id)
}

export function updateDraft(
  c: Context,
  id: string,
  v: z.infer<typeof S.draftPatch>,
) {
  const current = getDraft(c.db, id)
  const editing = v.title !== undefined || v.bodyMd !== undefined
  if (editing && v.expectedRevision !== current.revision) stale(current)
  if (v.projectId) project(c.db, v.projectId)
  const clock = now()
  patch(c.db, "md_drafts", id, {
    title: v.title,
    body_md: v.bodyMd,
    project_id: v.projectId,
    status: v.status,
    pinned: v.pinned === undefined ? undefined : Number(v.pinned),
    revision: editing ? current.revision + 1 : undefined,
    archived_at:
      v.status === undefined
        ? undefined
        : v.status === "archived"
          ? (current.archivedAt ?? clock)
          : null,
    updated_at: clock,
  })
  return getDraft(c.db, id)
}

export function deleteDraft(c: Context, id: string) {
  if (!run(c.db, `DELETE FROM md_drafts WHERE id=? AND ${inActiveProject("md_drafts")}`, id).changes)
    missing("草稿不存在")
  return { id }
}

export function convertDraft(
  c: Context,
  id: string,
  v: z.infer<typeof S.draftConvert>,
): S.ConvertResult {
  const { db } = c
  const draft = getDraft(db, id)
  if (v.expectedRevision !== draft.revision) stale(draft)
  if (v.projectId) project(db, v.projectId)
  if (
    v.parentRequirementId &&
    node(db, v.parentRequirementId).projectId !== v.projectId
  )
    conflict("需求与转换目标必须在同一空间")

  const baseX =
    rows<{ x: number | null }>(
      db,
      `SELECT max(rightmost_x) + 72 AS x FROM (
         SELECT max(x) + ? AS rightmost_x FROM nodes WHERE project_id IS ? AND archived_at IS NULL
         UNION ALL
         SELECT max(x+width) AS rightmost_x FROM canvas_frames WHERE project_id IS ?
       )`,
      CARD_WIDTH,
      v.projectId,
      v.projectId,
    )[0].x ?? 80
  const baseY = 80
  const created: S.WorkNode[] = []
  let parentId = v.parentRequirementId
  if (v.mode === "tree") {
    const requirement = createNode(c, {
      nodeKind: "requirement",
      projectId: v.projectId,
      title: v.title ?? draft.title,
      bodyMd: draft.bodyMd,
      imageIds: v.imageIds,
      x: baseX,
      y: baseY,
    })
    created.push(requirement)
    parentId = requirement.id
  }
  for (const [i, item] of v.items.entries()) {
    const content =
      v.mode === "single"
        ? { title: v.title ?? item.title, bodyMd: item.bodyMd || draft.bodyMd, imageIds: v.imageIds }
        : item
    created.push(
      parentId
        ? derive(c, parentId, content, true)
        : createNode(c, {
            ...content,
            nodeKind: v.nodeKind,
            projectId: v.projectId,
            x: baseX,
            y: baseY + i * CARD_ROW_HEIGHT,
          }),
    )
  }

  let frameId: string | null = null
  if (v.wrapInFrame && created.length >= 2) {
    const xs = created.map((n) => n.x)
    const ys = created.map((n) => n.y)
    const x = Math.min(...xs) - 24
    const y = Math.min(...ys) - 56
    frameId = createFrame(c, {
      projectId: v.projectId,
      title: "MD · " + draft.title,
      x,
      y,
      width: Math.max(...xs) + CARD_WIDTH + 24 - x,
      height: Math.max(...ys) + CARD_ROW_HEIGHT - y,
      styleVariant: "default",
    }).id
    const assign = db.prepare("UPDATE nodes SET canvas_frame_id=? WHERE id=?")
    for (const n of created) {
      assign.run(frameId, n.id)
      n.canvasFrameId = frameId
    }
  }

  for (const n of created) event(c, "draft.converted", n.id, { draftId: id })
  const clock = now()
  const status = {
    keep: "active",
    archive: "archived",
    mark_converted: "converted",
  }[v.after]
  patch(db, "md_drafts", id, {
    status,
    revision: draft.revision + 1,
    converted_node_ids_json: JSON.stringify([
      ...draft.links.map((link) => link.id),
      ...created.map((n) => n.id),
    ]),
    converted_at: draft.convertedAt ?? clock,
    archived_at: status === "archived" ? (draft.archivedAt ?? clock) : null,
    updated_at: clock,
  })
  return { draft: getDraft(db, id), created, frameId }
}
