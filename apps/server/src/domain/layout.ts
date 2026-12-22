import { isAbsolute } from "node:path"
import { normalizeT3Engine } from "@remy/shared"
import type {
  LayoutPatch,
  frameCreate,
  framePatch,
  projectCreate,
  projectPatch,
} from "@remy/shared"
import type { z } from "zod"
import { now, patch, run } from "../db"
import { compact } from "./placement"
import {
  canvas,
  conflict,
  frame,
  invalid,
  missing,
  node,
  project,
  stale,
  type Context,
} from "./model"

function projectText(value: string | null | undefined) {
  return value === undefined ? undefined : value?.trim() || null
}

export function saveProject(
  c: Context,
  v: z.infer<typeof projectPatch> | z.infer<typeof projectCreate>,
  id?: string,
) {
  const path = projectText(v.localPath)
  if (path && (!isAbsolute(path) || path.includes("\0"))) invalid("请填写本机绝对路径")
  const existing = id ? project(c.db, id) : null
  if (!id) {
    id = c.newId("project")
    run(
      c.db,
      "INSERT INTO projects(id,name,kind,sort_key) VALUES(?,?,?,(SELECT count(*) FROM projects))",
      id,
      v.name!,
      v.kind ?? "workstream",
    )
  }
  const changedPath = existing && path !== undefined && path !== existing.localPath
  const projectId = projectText(v.t3ProjectId)
  patch(c.db, "projects", id, {
    name: v.name,
    kind: v.kind,
    icon: v.icon,
    icon_color: v.iconColor,
    identity_color: v.color,
    default_t3_engine_json: v.defaultT3Engine
      ? JSON.stringify(normalizeT3Engine(v.defaultT3Engine))
      : v.defaultT3Engine,
    description: projectText(v.description),
    local_path: path,
    t3_project_id: changedPath && projectId === undefined ? null : projectId,
    t3_environment_id: projectText(v.t3EnvironmentId),
    updated_at: now(),
  })
  return project(c.db, id)
}
export function setProjectArchived(c: Context, id: string, archived: boolean) {
  const clock = now()
  const result = run(
    c.db,
    `UPDATE projects SET archived_at=?,updated_at=? WHERE id=? AND archived_at IS ${archived ? "NULL" : "NOT NULL"}`,
    archived ? clock : null, clock, id,
  )
  if (!result.changes) missing(archived ? "项目不存在或已删除" : "未找到已删除的项目")
  if (archived) return { id }
  // New cards may have taken the hidden cards' former positions.
  compact(c.db)
  return project(c.db, id)
}
export function createFrame(c: Context, v: z.infer<typeof frameCreate>) {
  if (v.projectId) project(c.db, v.projectId)
  const id = c.newId("frame")
  run(
    c.db,
    `INSERT INTO canvas_frames(id,project_id,title,x,y,width,height,style_variant,z_index,sort_key)
   SELECT ?,?,?,?,?,?,?,?,coalesce(max(z_index),0)+1,coalesce(max(sort_key),0)+1 FROM canvas_frames WHERE project_id IS ?`,
    id,
    v.projectId,
    v.title,
    v.x,
    v.y,
    v.width,
    v.height,
    v.styleVariant,
    v.projectId,
  )
  return frame(c.db, id)
}
export function updateFrame(
  c: Context,
  id: string,
  v: z.infer<typeof framePatch>,
) {
  frame(c.db, id)
  patch(c.db, "canvas_frames", id, {
    title: v.title,
    style_variant: v.styleVariant,
    updated_at: now(),
  })
  return frame(c.db, id)
}
export function deleteFrame(c: Context, id: string) {
  frame(c.db, id)
  run(
    c.db,
    "UPDATE nodes SET canvas_frame_id=NULL,layout_revision=layout_revision+1,updated_at=? WHERE canvas_frame_id=?",
    now(),
    id,
  )
  run(c.db, "DELETE FROM canvas_frames WHERE id=?", id)
  return { id }
}
export function layout(c: Context, v: LayoutPatch) {
  const pid = v.space === "none" ? null : project(c.db, v.space).id
  // Compare the full batch before writing so the conflict snapshot contains only committed positions.
  for (const item of [...v.frames, ...v.nodes]) {
    const obj = "width" in item ? frame(c.db, item.id) : node(c.db, item.id)
    if (obj.projectId !== pid) conflict("布局对象不在当前空间")
    if (item.expectedLayoutRevision !== obj.layoutRevision)
      stale(canvas(c.db, v.space))
    if (
      "frameId" in item &&
      item.frameId &&
      frame(c.db, item.frameId).projectId !== pid
    )
      conflict("矩形框不在当前空间")
  }
  for (const f of v.frames)
    patch(c.db, "canvas_frames", f.id, {
      x: f.x,
      y: f.y,
      width: f.width,
      height: f.height,
      layout_revision: f.expectedLayoutRevision + 1,
      updated_at: now(),
    })
  for (const n of v.nodes)
    patch(c.db, "nodes", n.id, {
      x: n.x,
      y: n.y,
      canvas_frame_id: n.frameId,
      layout_revision: n.expectedLayoutRevision + 1,
      updated_at: now(),
    })
  return canvas(c.db, v.space)
}
