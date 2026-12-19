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
import {
  canvas,
  conflict,
  frame,
  node,
  project,
  stale,
  type Context,
} from "./model"

export function saveProject(
  c: Context,
  v: z.infer<typeof projectPatch> | z.infer<typeof projectCreate>,
  id?: string,
) {
  if (!id) {
    id = c.newId("project")
    run(
      c.db,
      "INSERT INTO projects(id,name,kind,sort_key) VALUES(?,?,?,(SELECT count(*) FROM projects))",
      id,
      v.name!,
      v.kind ?? "workstream",
    )
  } else project(c.db, id)
  patch(c.db, "projects", id, {
    name: v.name,
    kind: v.kind,
    icon: v.icon,
    color: v.color,
    default_t3_engine_json: v.defaultT3Engine
      ? JSON.stringify(normalizeT3Engine(v.defaultT3Engine))
      : v.defaultT3Engine,
    local_path: v.localPath,
    t3_project_id: v.t3ProjectId,
    t3_environment_id: v.t3EnvironmentId,
    updated_at: now(),
  })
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
