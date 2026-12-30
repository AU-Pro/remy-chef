import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { privateFiles, localAuthority } from "../local"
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
  conflict,
  deleteEdge,
  context,
  invalid,
  missing,
  Problem,
  projects,
  projectSummaries,
  recordEdge,
} from "../domain/model"
import {
  archive,
  complete,
  convertNode,
  createNode,
  deleteSelection,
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
  createCanvasImage,
  createFrame,
  deleteFrame,
  layout,
  saveProject,
  setProjectArchived,
  updateFrame,
} from "../domain/layout"
import {
  changeMode,
  createColumn,
  createDivider,
  move,
  removeColumn,
  removeDivider,
  reorder,
  updateColumn,
} from "../domain/board"
import { board } from "../domain/placement"
import { pipeline } from "../domain/pipeline"
import { getSettings, updateSettings } from "../domain/settings"
import { transition } from "../domain/stages"
import { createHistory, type Operation } from "../domain/history"
import { readMedia, uploadMedia } from "../domain/media"
import { registerCryo } from "./cryo"
import { registerT3 } from "./t3"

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
// This is a view key, not a project filter or an authorization credential.
function historyKey(h: Http) {
  const session = h.req.header("X-Remy-Session")
  const scope = h.req.header("X-Remy-Scope")
  if (!session && !scope) return
  if (!z.uuidv4().safeParse(session).success || !scope)
    return conflict("缺少有效的标签页或工作区标识")
  let decoded: string
  try {
    decoded = decodeURIComponent(scope)
  } catch {
    return conflict("工作区标识无效")
  }
  if (!decoded.trim()) return conflict("工作区标识无效")
  return session + ":" + decoded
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
    privatePaths = privateFiles(db.location())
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
  const history = createHistory(c)
  for (const direction of ["undo", "redo"] as const)
    app.post("/api/history/" + direction, async (h) => {
      const key = historyKey(h) ?? conflict("缺少标签页和工作区标识，无法恢复操作")
      const { id } = await body(h, z.strictObject({ id: S.id }))
      const { label, header } = history.replay(key, direction, id)
      h.header("X-Remy-History", header)
      return h.json({ label })
    })

  const write = <T>(
    method: "post" | "patch" | "put" | "delete",
    path: string,
    schema: z.ZodType<T>,
    fn: (v: T, id: string) => unknown,
    options: {
      created?: boolean
      optional?: boolean
      history?: string | ((input: T) => Operation | undefined)
      resetHistory?: boolean
    } = {},
  ) => {
    app[method]("/api" + path, async (h) => {
      const v = await body(h, schema, options.optional)
      const save = () => fn(v, h.req.param("id") ?? "")
      const operation = typeof options.history === "string"
        ? { label: options.history }
        : options.history?.(v)
      const key = operation && historyKey(h)
      const status = options.created ? 201 : 200
      if (key && operation) {
        const { result, header } = history.record(key, operation, save)
        h.header("X-Remy-History", header)
        return h.json(result, status)
      }
      const result = withTransaction(db, save)
      if (options.resetHistory) history.clear()
      return h.json(result, status)
    })
  }
  const empty = z.strictObject({})
  const draftListStatus = z
    .enum(["open", "active", "converted", "archived", "all"])
    .default("open")
  app.get("/api/health", (h) => h.json({ ok: true, version: "0.9.0" }))
  // data_version tracks commits by other connections (CLI/MCP). The two
  // background jobs use this connection, so include their own update stamps.
  const changes = db.prepare(`
    SELECT data_version AS external,
      (SELECT json_group_array(id ORDER BY id) FROM projects WHERE archived_at IS NOT NULL) AS archived_projects,
      (SELECT max(updated_at) FROM t3_thread_links) AS threads,
      (SELECT updated_at FROM app_settings WHERE key='cryoLastScan') AS cryo
    FROM pragma_data_version
  `)
  app.get("/api/changes", (h) => h.json(changes.get()))
  app.post("/api/media", async (h) => h.json(await uploadMedia(db, h.req.raw), 201))
  app.get("/api/media/:id", (h) => {
    const id = h.req.param("id")
    if (h.req.path !== "/api/media/" + id || new URL(h.req.url).search) return missing("图片不存在")
    const file = readMedia(db, id)
    if (!file) return missing("图片不存在")
    return h.body(file.bytes, 200, {
      "Content-Type": file.mime,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=31536000, immutable",
    })
  })
  registerCryo(app, db)
  registerT3(app, db)
  app.get("/api/drafts", (h) =>
    h.json(listDrafts(db, draftListStatus.parse(h.req.query("status")))),
  )
  app.get("/api/drafts/:id", (h) => h.json(getDraft(db, h.req.param("id"))))
  write("post", "/drafts", S.draftCreate, (v) => createDraft(c, v), { created: true })
  write("patch", "/drafts/:id", S.draftPatch, (v, id) => updateDraft(c, id, v))
  write("delete", "/drafts/:id", empty, (_, id) => deleteDraft(c, id), { optional: true })
  write(
    "post",
    "/drafts/:id/convert",
    S.draftConvert,
    (v, id) => convertDraft(c, id, v),
    { created: true },
  )
  app.get("/api/pipeline", (h) =>
    h.json(pipeline(db, S.CanvasSpace.parse(h.req.query("space") ?? "all"))),
  )
  app.post("/api/projects/pick-directory", async (h) => {
    await body(h, empty, true)
    if (process.platform !== "darwin") return invalid("系统选目录仅支持 macOS，请手填绝对路径")
    const script = `try
      return POSIX path of (choose folder with prompt "选择项目目录")
    on error number -128
      return ""
    end try`
    try {
      const { stdout } = await promisify(execFile)("/usr/bin/osascript", ["-e", script])
      const path = stdout.replace(/\n$/, "")
      return h.json({ directory: path === "/" ? path : path.replace(/\/$/, "") || null })
    } catch {
      return invalid("无法打开系统目录选择器，请重试或手填绝对路径")
    }
  })
  app.get("/api/projects", (h) => h.json(projects(db)))
  app.get("/api/projects/archived", (h) => h.json(projectSummaries(db)))
  app.get("/api/projects/:id/impact", (h) =>
    h.json(projectSummaries(db, h.req.param("id"))[0] ?? missing("项目不存在或已删除")),
  )
  write("delete", "/projects/:id", empty, (_, id) => setProjectArchived(c, id, true), { optional: true })
  write("post", "/projects/:id/restore", empty, (_, id) => setProjectArchived(c, id, false), { optional: true })
  write("post", "/projects", S.projectCreate, (v) => saveProject(c, v), { created: true })
  write("patch", "/projects/:id", S.projectPatch, (v, id) =>
    saveProject(c, v, id),
  )
  write("put", "/projects/:id/board-mode", S.boardMode, (v, id) =>
    changeMode(c, id, v.mode),
  )
  app.get("/api/canvas", (h) =>
    h.json(canvas(db, S.CanvasSpace.parse(h.req.query("space")))),
  )
  write("post", "/canvas/images", S.canvasImageCreate, (v) => createCanvasImage(c, v), {
    created: true, history: "添加图片",
  })
  write("post", "/frames", S.frameCreate, (v) => createFrame(c, v), { created: true, history: "新建矩形框" })
  write("patch", "/frames/:id", S.framePatch, (v, id) => updateFrame(c, id, v), { history: "编辑矩形框" })
  write(
    "delete",
    "/frames/:id",
    empty,
    (_, id) => deleteFrame(c, id),
    { optional: true, history: "删除矩形框" },
  )
  write("patch", "/canvas/layout", S.LayoutPatch, (v) => layout(c, v), { history: "调整布局" })
  write("post", "/canvas/delete", S.CanvasDelete, (v) => deleteSelection(c, v), { history: "删除画布所选内容" })
  write("post", "/nodes", S.nodeCreate, (v) => createNode(c, v), {
    created: true, history: (v) => ({ label: "新建" + (v.nodeKind === "task" ? " Task" : S.kindNames[v.nodeKind]) }),
  })
  app.get("/api/nodes/:id", (h) => h.json(detail(db, h.req.param("id"))))
  write("post", "/nodes/:id/convert", S.nodeConvert, (v, id) => convertNode(c, id, v))
  write("patch", "/nodes/:id", S.nodePatch, (v, id) => updateNode(c, id, v), {
    history: (v) => {
      if (v.title !== undefined || v.bodyMd !== undefined || v.imageIds !== undefined || v.targetVersion !== undefined) return
      const scheme = v.cardColor !== undefined || v.cardWash !== undefined
      const border = v.borderWidth !== undefined || v.borderColor !== undefined
      if (v.icon === undefined && v.iconColor === undefined && v.importance === undefined && v.urgency === undefined) {
        if (border && !scheme) return { label: "调整卡片边框" }
        if (scheme && !border) return { label: "调整卡片配色" }
      }
      return { label: "调整任务" }
    },
  })
  write("delete", "/nodes/:id", empty, (_, id) => archive(c, id), { optional: true, history: "归档节点" })
  write(
    "post",
    "/nodes/:id/duplicate",
    empty,
    (_, id) => duplicate(c, id),
    { created: true, optional: true, history: "复制节点" },
  )
  write("post", "/evolution/merge", S.merge, (v) => merge(c, v), { created: true, history: "合并节点" })
  write("post", "/evolution/split", S.split, (v) => split(c, v), { created: true, history: "拆分节点" })
  write(
    "post",
    "/evolution/quick-task",
    S.quickTask,
    (v) => derive(c, v.sourceId, v, false),
    { created: true, history: "派生 Task" },
  )
  for (const op of ["freeze", "unfreeze"] as const)
    write("post", "/evolution/" + op, S.freeze, (v) => freeze(c, v.nodeIds, op === "unfreeze"), {
      history: (v) => op === "freeze" ? { label: "冻结节点" } : { label: "解冻节点", thaw: v.nodeIds },
    })
  write(
    "post",
    "/edges",
    S.visualEdge,
    (v) => recordEdge(c, v.sourceNodeId, v.targetNodeId, "reference", v.sourceSide, v.targetSide),
    { created: true, history: "添加引用" },
  )
  write(
    "delete",
    "/edges/:id",
    empty,
    (_, id) => deleteEdge(c, id),
    { optional: true, history: "删除引用" },
  )
  write(
    "post",
    "/requirements/:id/tasks",
    S.content,
    (v, id) => derive(c, id, v, true),
    { created: true, history: "派生 Task" },
  )
  write(
    "post",
    "/requirements/:id/complete",
    empty,
    (_, id) => complete(c, id),
    { optional: true },
  )
  app.get("/api/board", (h) =>
    h.json(board(db, S.BoardView.parse(h.req.query()))),
  )
  write("post", "/board/dividers", S.boardDividerCreate, (v) => createDivider(c, v), {
    created: true, history: "添加挡板",
  })
  write("delete", "/board/dividers/:id", empty, (_, id) => removeDivider(c, id), {
    optional: true, history: "移除挡板",
  })
  write("post", "/board/moves", S.BoardMove, (v) => move(c, v), {
    history: (v) => !v.action || v.action === "advance" ? { label: "移动卡片", taskId: v.taskId } : undefined,
  })
  write(
    "post",
    "/board/columns",
    S.columnCreate,
    (v) => createColumn(c, v),
    { created: true, history: "新建泳道" },
  )
  write("put", "/board/columns/order", S.columnOrder, (v) => reorder(c, v), { history: "调整泳道顺序" })
  write("patch", "/board/columns/:id", S.columnPatch, (v, id) => updateColumn(c, id, v), {
    history: "编辑泳道",
  })
  write(
    "delete",
    "/board/columns/:id",
    S.columnDelete,
    (v, id) => removeColumn(c, id, v),
    { optional: true, history: "删除泳道" },
  )
  app.get("/api/tasks/:id/process", (h) =>
    h.json(processDetail(db, h.req.param("id"))),
  )
  write("post", "/streams/:id/stage", S.StageCommand, (v, id) => transition(c, id, v), {
    history: (v) => v.action === "advance" ? { label: "推进阶段" } : undefined,
  })
  app.get("/api/settings", (h) => h.json(getSettings(db)))
  write("patch", "/settings", S.settingsPatch, (v) => updateSettings(c, v))
  app.get("/api/seed/preview", (h) =>
    h.json(withTransaction(db, () => preview(db))),
  )
  for (const op of ["clear", "reload"] as const)
    write("post", "/seed/" + op, empty, () => applySeed(db, op), { optional: true, resetHistory: true })
  app.all("/api/*", () => missing("接口不存在"))
  app.get("*", (h) => {
    const pathname = decodeURIComponent(new URL(h.req.url).pathname)
    const name = ["/", "/canvas", "/board", "/guide"].includes(pathname)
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
        privatePaths.has(resolve(base, name)) ||
        privatePaths.has(join(root, "apps/web/public", rel)) ||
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
