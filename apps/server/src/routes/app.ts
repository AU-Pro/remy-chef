import { databaseFiles, localAuthority } from "../local"
import { Hono, type Context as Http } from "hono"
import { readFileSync, realpathSync, statSync } from "node:fs"
import { join, relative, resolve, isAbsolute, sep } from "node:path"
import { getMimeType } from "hono/utils/mime"
import { z } from "zod"
import * as S from "@remy/shared"
import { root, withTransaction, type DB } from "../db"
import { applySeed, preview } from "../db/seed"
import {
  convertDraft,
  createDraft,
  deleteDraft,
  getDraft,
  listDrafts,
  updateDraft,
} from "../domain/drafts"
import {
  canvas,
  deleteEdge,
  context,
  invalid,
  missing,
  Problem,
  projects,
  recordEdge,
} from "../domain/model"
import {
  archive,
  complete,
  createNode,
  derive,
  detail,
  duplicate,
  freeze,
  merge,
  processDetail,
  split,
  updateNode,
} from "../domain/nodes"
import {
  createFrame,
  deleteFrame,
  layout,
  saveProject,
  updateFrame,
} from "../domain/layout"
import {
  changeMode,
  createColumn,
  move,
  removeColumn,
  reorder,
  updateColumn,
} from "../domain/board"
import { board } from "../domain/placement"
import { pipeline } from "../domain/pipeline"
import { getSettings, updateSettings } from "../domain/settings"
import { transition } from "../domain/stages"

async function body<T>(h: Http, schema: z.ZodType<T>, optional = false) {
  const raw = await h.req.text()
  let value: unknown
  try {
    value = optional && !raw ? {} : JSON.parse(raw)
  } catch {
    return invalid("请求需要有效的 JSON")
  }
  return schema.parse(value)
}
const allowedOrigins = new Set([
  "http://127.0.0.1:5173",
  "http://localhost:5173",
  "http://127.0.0.1:4310",
  "http://localhost:4310",
])
export function createApp(db: DB, dist = join(root, "apps/web/dist")) {
  const app = new Hono<{ Bindings: { incoming?: { url?: string } } }>(),
    c = context(db),
    privateFiles = databaseFiles(db.location())
  app.use("*", async (h, next) => {
    const host = h.req.header("host") ?? ""
    if (!localAuthority(host))
      throw new Problem(403, "forbidden", "仅接受本机请求")
    if (["POST", "PUT", "PATCH", "DELETE"].includes(h.req.method)) {
      const origin = h.req.header("origin") ?? ""
      if (
        origin !== new URL("http://" + host).origin &&
        !allowedOrigins.has(origin)
      )
        throw new Problem(403, "forbidden", "请求来源未获允许")
    }
    const raw = h.env?.incoming?.url ?? h.req.url
    let path = String(raw).split("?")[0]
    try {
      for (let i = 0; i < 3; i++) path = decodeURIComponent(path)
    } catch {
      return missing("路径无效")
    }
    if (
      path.includes("\\") ||
      path.includes("\0") ||
      /(?:^|\/)\.{1,2}(?:\/|$)|(?:^|\/)\.[^/]|\.sqlite(?:$|[-.])/.test(path)
    )
      return missing()
    await next()
  })
  app.onError((e, h) => {
    if (e instanceof Problem)
      return h.json(
        { error: { code: e.code, message: e.message, details: e.details } },
        e.status,
      )
    if (e instanceof z.ZodError)
      return h.json(
        {
          error: {
            code: "invalid_input",
            message: "请检查输入内容",
            details: e.issues,
          },
        },
        422,
      )
    console.error(e)
    return h.json(
      { error: { code: "internal_error", message: "未能保存此次操作" } },
      500,
    )
  })
  const write = <T>(
    method: "post" | "patch" | "put" | "delete",
    path: string,
    schema: z.ZodType<T>,
    fn: (v: T, id: string) => unknown,
    created = false,
    optional = false,
  ) => {
    app[method]("/api" + path, async (h) => {
      const v = await body(h, schema, optional)
      const result = withTransaction(db, () => fn(v, h.req.param("id") ?? ""))
      return h.json(result, created ? 201 : 200)
    })
  }
  const empty = z.strictObject({})
  const draftListStatus = z
    .enum(["open", "active", "converted", "archived", "all"])
    .default("open")
  app.get("/api/health", (h) => h.json({ ok: true, version: "0.6.0" }))
  app.get("/api/drafts", (h) =>
    h.json(listDrafts(db, draftListStatus.parse(h.req.query("status")))),
  )
  app.get("/api/drafts/:id", (h) => h.json(getDraft(db, h.req.param("id"))))
  write("post", "/drafts", S.draftCreate, (v) => createDraft(c, v), true)
  write("patch", "/drafts/:id", S.draftPatch, (v, id) => updateDraft(c, id, v))
  write("delete", "/drafts/:id", empty, (_, id) => deleteDraft(c, id), false, true)
  write(
    "post",
    "/drafts/:id/convert",
    S.draftConvert,
    (v, id) => convertDraft(c, id, v),
    true,
  )
  app.get("/api/pipeline", (h) =>
    h.json(pipeline(db, S.CanvasSpace.parse(h.req.query("space") ?? "all"))),
  )
  app.get("/api/projects", (h) => h.json(projects(db)))
  write("post", "/projects", S.projectCreate, (v) => saveProject(c, v), true)
  write("patch", "/projects/:id", S.projectPatch, (v, id) =>
    saveProject(c, v, id),
  )
  write("put", "/projects/:id/board-mode", S.boardMode, (v, id) =>
    changeMode(c, id, v.mode),
  )
  app.get("/api/canvas", (h) =>
    h.json(canvas(db, S.CanvasSpace.parse(h.req.query("space")))),
  )
  write("post", "/frames", S.frameCreate, (v) => createFrame(c, v), true)
  write("patch", "/frames/:id", S.framePatch, (v, id) => updateFrame(c, id, v))
  write(
    "delete",
    "/frames/:id",
    empty,
    (_, id) => deleteFrame(c, id),
    false,
    true,
  )
  write("patch", "/canvas/layout", S.LayoutPatch, (v) => layout(c, v))
  write("post", "/nodes", S.nodeCreate, (v) => createNode(c, v), true)
  app.get("/api/nodes/:id", (h) => h.json(detail(db, h.req.param("id"))))
  write("patch", "/nodes/:id", S.nodePatch, (v, id) => updateNode(c, id, v))
  write("delete", "/nodes/:id", empty, (_, id) => archive(c, id), false, true)
  write(
    "post",
    "/nodes/:id/duplicate",
    empty,
    (_, id) => duplicate(c, id),
    true,
    true,
  )
  write("post", "/evolution/merge", S.merge, (v) => merge(c, v), true)
  write("post", "/evolution/split", S.split, (v) => split(c, v), true)
  write(
    "post",
    "/evolution/quick-task",
    S.quickTask,
    (v) => derive(c, v.sourceId, v, false),
    true,
  )
  for (const op of ["freeze", "unfreeze"] as const)
    write("post", "/evolution/" + op, S.freeze, (v) =>
      freeze(c, v.nodeIds, op === "unfreeze"),
    )
  write(
    "post",
    "/edges",
    S.visualEdge,
    (v) => recordEdge(c, v.sourceNodeId, v.targetNodeId, "reference"),
    true,
  )
  write(
    "delete",
    "/edges/:id",
    empty,
    (_, id) => deleteEdge(c, id),
    false,
    true,
  )
  write(
    "post",
    "/requirements/:id/tasks",
    S.content,
    (v, id) => derive(c, id, v, true),
    true,
  )
  write(
    "post",
    "/requirements/:id/complete",
    empty,
    (_, id) => complete(c, id),
    false,
    true,
  )
  app.get("/api/board", (h) =>
    h.json(board(db, S.BoardView.parse(h.req.query()))),
  )
  write("post", "/board/moves", S.BoardMove, (v) => move(c, v))
  write(
    "post",
    "/board/columns",
    S.columnCreate,
    (v) => createColumn(c, v),
    true,
  )
  write("put", "/board/columns/order", S.columnOrder, (v) => reorder(c, v))
  write("patch", "/board/columns/:id", S.columnPatch, (v, id) =>
    updateColumn(c, id, v),
  )
  write(
    "delete",
    "/board/columns/:id",
    S.columnDelete,
    (v, id) => removeColumn(c, id, v),
    false,
    true,
  )
  app.get("/api/tasks/:id/process", (h) =>
    h.json(processDetail(db, h.req.param("id"))),
  )
  write("post", "/streams/:id/stage", S.StageCommand, (v, id) =>
    transition(c, id, v),
  )
  app.get("/api/settings", (h) => h.json(getSettings(db)))
  write("patch", "/settings", S.settingsPatch, (v) => updateSettings(c, v))
  app.get("/api/seed/preview", (h) =>
    h.json(withTransaction(db, () => preview(db))),
  )
  for (const op of ["clear", "reload"] as const)
    write("post", "/seed/" + op, empty, () => applySeed(db, op), false, true)
  app.all("/api/*", () => missing("接口不存在"))
  app.get("*", (h) => {
    const pathname = decodeURIComponent(new URL(h.req.url).pathname)
    const name = ["/", "/canvas", "/board"].includes(pathname)
      ? "index.html"
      : pathname.slice(1)
    let file: string
    try {
      const base = realpathSync(dist)
      file = realpathSync(resolve(base, name))
      const rel = relative(base, file)
      if (
        rel === ".." ||
        rel.startsWith(".." + sep) ||
        isAbsolute(rel) ||
        rel.split(sep).some((part) => part.startsWith(".")) ||
        /\.sqlite(?:$|[-.])/.test(rel) ||
        privateFiles.has(file) ||
        privateFiles.has(join(root, "apps/web/public", rel)) ||
        !statSync(file).isFile()
      )
        return missing()
    } catch {
      return missing()
    }
    return h.body(new Uint8Array(readFileSync(file)), 200, {
      "Content-Type": getMimeType(file) ?? "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
    })
  })
  return app
}
