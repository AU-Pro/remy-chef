import type { Context as Http, Hono } from "hono"
import { batchCreate, streamDispatch, streamSend, streamSync, threadMessageLimit } from "@remy/shared"
import { withTransaction, type DB } from "../db"
import { context, invalid } from "../domain/model"
import { createBatch, readStreamEngine, readStreamMessages, taskExecution } from "../domain/t3"
import { T3Error } from "../domain/t3-cli"
import { previewHandoff } from "../domain/t3-handoff"
import { operateT3 } from "../domain/t3-bridge"
import { authorizeImages, completeImageAuthorization, imageGrant } from "../domain/t3-oauth"

export { startT3Sync } from "../domain/t3-bridge"

async function body(h: Http) {
  const text = await h.req.text()
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    return invalid("请求需要有效的 JSON")
  }
}

export function registerT3(app: Hono<{ Bindings: { incoming?: { url?: string } } }>, db: DB) {
  const c = context(db)
  const callback = "/api/t3/attachments/callback"
  // createApp restricts Host to the loopback interface and checks POST origins.
  const redirectUri = (h: Http) => "http://" + h.req.header("host") + callback
  app.get("/api/t3/attachments/status", (h) => {
    h.header("Cache-Control", "no-store")
    try {
      imageGrant(db)
      return h.json({ authorized: true })
    } catch (error) {
      if (!(error instanceof T3Error)) throw error
      return h.json({ authorized: false, reason: error.message })
    }
  })
  app.post("/api/t3/attachments/authorize", async (h) => {
    h.header("Cache-Control", "no-store")
    h.header("Referrer-Policy", "no-referrer")
    try {
      return h.redirect(await authorizeImages(db, redirectUri(h)), 303)
    } catch (error) {
      return h.text(error instanceof T3Error ? error.message : "无法连接 T3，请重试", 422)
    }
  })
  app.get(callback, async (h) => {
    h.header("Cache-Control", "no-store")
    h.header("Referrer-Policy", "no-referrer")
    try {
      await completeImageAuthorization(db, redirectUri(h), new URL(h.req.url).searchParams)
      return h.text("已授权 Remy 发送图片。请关闭此页，返回派发窗口核对。")
    } catch (error) {
      return h.text(error instanceof T3Error ? error.message : "未能完成授权，请返回 Remy 重试", 422)
    }
  })
  app.get("/api/tasks/:id/streams/:streamId/engine", async (h) => {
    h.header("Cache-Control", "no-store")
    if (new URL(h.req.url).searchParams.size) return invalid("引擎核对不接受额外参数")
    const { id, streamId } = h.req.param()
    return h.json(await readStreamEngine(db, id, streamId, h.req.raw.signal))
  })
  app.get("/api/tasks/:id/streams/:streamId/messages", async (h) => {
    h.header("Cache-Control", "no-store")
    const params = new URL(h.req.url).searchParams
    const limit = threadMessageLimit.safeParse(params.size ? params.get("limit") : "20")
    if (!limit.success || params.size > 1)
      return invalid("仅可指定最近 20、50 或 100 条消息")
    try {
      const { id, streamId } = h.req.param()
      return h.json(await readStreamMessages(db, id, streamId, limit.data, h.req.raw.signal))
    } catch (error) {
      if (!(error instanceof T3Error)) throw error
      return h.json({ error: { code: "t3_unavailable", message: "无法读取 T3 对话，请核对会话和本机连接" } }, 502)
    }
  })
  app.get("/api/tasks/:id/t3", (h) => h.json(taskExecution(db, h.req.param("id"))))
  app.get("/api/tasks/:id/t3/preview", (h) => {
    h.header("Cache-Control", "no-store")
    return h.json(previewHandoff(db, h.req.param("id"), h.req.query("streamId")))
  })
  app.post("/api/tasks/:id/batches", async (h) => {
    const input = batchCreate.parse(await body(h))
    return h.json(
      withTransaction(db, () => createBatch(c, h.req.param("id"), input)),
      201,
    )
  })
  app.post("/api/streams/:id/dispatch", async (h) => {
    const input = streamDispatch.parse(await body(h))
    const id = await operateT3(c, h.req.param("id"), { type: "dispatch", input })
    return h.json(taskExecution(db, id))
  })
  app.post("/api/streams/:id/send", async (h) => {
    const input = streamSend.parse(await body(h))
    const id = await operateT3(c, h.req.param("id"), { type: "send", ...input })
    return h.json(taskExecution(db, id))
  })
  app.post("/api/streams/:id/sync", async (h) => {
    const input = streamSync.parse(await body(h))
    const id = await operateT3(c, h.req.param("id"), {
      type: "sync", confirmedRequestId: "clientRequestId" in input ? input.clientRequestId : undefined,
    })
    return h.json(taskExecution(db, id))
  })
}
