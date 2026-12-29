import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js"
import { T3_IMAGE_LIMIT, T3_IMAGE_MESSAGE_LIMIT, type HandoffPreview } from "@remy/shared"
import { z } from "zod"
import { withTransaction, type DB } from "../db"
import { readMedia } from "./media"
import { event, type Context } from "./model"
import { checkWorktreeBase, identifier, T3Error, timeoutMs } from "./t3-cli"
import { previewHandoff, type Binding, type ImageAttempt } from "./t3-handoff"
import { imageGrant, revokeImageGrant } from "./t3-oauth"
import { projectDirectory } from "./t3-projects"

const uploadTicket = z.object({
  attachmentId: z.string().min(1),
  relativeUrl: z.string(),
  uploadUrl: z.string().optional(),
})
const projectInfo = z.object({
  id: identifier, workspaceRoot: z.string(), archivedAt: z.nullish(z.string()), deletedAt: z.null(),
  environmentId: identifier.optional(),
  trackedFolders: z.array(z.object({ path: z.string() })).default([]),
})
const threadInfo = z.object({
  thread: z.object({
    threadId: identifier, projectId: identifier, status: z.string(),
    activeRunId: z.string().nullable(), pendingRequestCount: z.number(),
    readOnly: z.boolean().nullish(), archived: z.boolean(),
  }),
})
const sent = z.object({ threadId: identifier, messageId: z.string().min(1) })
const launched = z.object({ threadId: identifier, projectId: identifier })
const prepare = "t3_attachment_prepare_upload"
const discard = "t3_attachment_discard"
const send = "t3_thread_send_attachments"
const launch = "t3_thread_launch"

export const imageMarker = (id: string) => `【Remy 续发编号 ${id}】`

function filesForUpload(db: DB, preview: HandoffPreview, message: string) {
  if (message.length > T3_IMAGE_MESSAGE_LIMIT)
    throw new T3Error("带图交接全文超过 120,000 个字符，请精简后再派发")
  if (preview.images.length > T3_IMAGE_LIMIT)
    throw new T3Error("每次最多发送 8 张参考图，请调整关联后重试")
  return preview.images.map(({ url, available }, index) => {
    const file = available && readMedia(db, url.slice("/api/media/".length))
    if (!file) throw new T3Error(`图 ${index + 1} 无法读取，请检查原图后重试`)
    const ext = file.mime === "image/jpeg" ? "jpg" : file.mime.slice("image/".length)
    const upload = {
      type: "image", name: `图 ${index + 1}.${ext}`, mimeType: file.mime, sizeBytes: file.bytes.length,
    }
    return { upload, bytes: file.bytes }
  })
}

class Rejected extends T3Error {}

// An HTTP or SDK error may include a bearer token, upload URL, or message body.
// Only fixed diagnostics leave the protocol boundary.
async function connect(db: DB, client: Client) {
  const grant = imageGrant(db)
  const transport = new StreamableHTTPClientTransport(new URL("/mcp", grant.origin), {
    requestInit: { headers: { Authorization: "Bearer " + grant.token } },
    fetch: async (url, init) => {
      const response = await fetch(url, { ...init, redirect: "error" })
      if (response.status === 401 || response.status === 403) {
        revokeImageGrant(db, grant)
        throw new Rejected("本机 T3 操作权限已失效，请重新授权")
      }
      return response
    },
  })
  const options = { timeout: timeoutMs() }
  await client.connect(transport, options)
  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args }, undefined, options)
    if (result.isError) {
      const detail = JSON.stringify(result.structuredContent ?? result.content)
      if (/capability_denied|permission_denied|insufficient_scope/.test(detail)) {
        revokeImageGrant(db, grant)
        throw new Rejected("T3 未允许本次操作，请核对会话权限或重新授权")
      }
      if (/invalid_request|invalid_params/.test(detail))
        throw new Rejected("T3 拒绝了参数，请核对会话、工作树和主控选项")
      throw new T3Error(`T3 工具 ${name} 未确认成功，请核对权限和项目设置`)
    }
    if (result.structuredContent) return result.structuredContent
    const first = Array.isArray(result.content) && result.content[0]
    if (first?.type === "text") return JSON.parse(first.text) as unknown
  }

  async function checkTools(action: string) {
    const tools = new Map<string, object>()
    let cursor: string | undefined
    do {
      const page = await client.request({ method: "tools/list", params: { cursor } }, ListToolsResultSchema, options)
      for (const tool of page.tools) tools.set(tool.name, tool.inputSchema.properties ?? {})
      cursor = page.nextCursor
    } while (cursor)
    const parameters = tools.get(action)
    if (!parameters || !tools.has(prepare) || !tools.has(discard))
      throw new T3Error("本机 T3 未提供所需的图片派发工具，请核对版本和操作权限")
    const fields = action === launch ? ["projectId", "modelSelection", "workspaceStrategy", "title"] : ["threadId"]
    if (![...fields, "attachments", "message", "clientRequestId"].every((key) => key in parameters))
      throw new T3Error("本机 T3 无法保留附件、派发编号或执行配置，请升级后重试")
  }

  async function verify(link: Binding) {
    const environment = await call("t3_environment_read", {})
    if (!z.object({ environmentId: z.literal(grant.environment) }).safeParse(environment).success ||
        link.environmentId !== grant.environment)
      throw new T3Error("T3 环境与原派发目标不一致")
    const project = projectInfo.parse(await call("t3_project_read", { projectId: link.dispatchProject }))
    if (project.id !== link.dispatchProject || project.archivedAt ||
        (project.environmentId && project.environmentId !== grant.environment) ||
        !link.dispatchDirectory || projectDirectory(project.workspaceRoot) !== link.dispatchDirectory)
      throw new T3Error("T3 项目或目录与原派发目标不一致")
    if (!link.t3ThreadId && link.dispatchWorktree && link.dispatchBaseRef)
      await checkWorktreeBase(link.dispatchDirectory, project.trackedFolders, link.dispatchBaseRef)
    if (link.t3ThreadId) {
      const { thread } = threadInfo.parse(await call("t3_thread_read", {
        threadId: link.t3ThreadId, limit: 1, maxCharsPerItem: 1,
      }))
      if (thread.threadId !== link.t3ThreadId || thread.projectId !== project.id || thread.archived || thread.readOnly)
        throw new T3Error("原 T3 会话不可写或已变更，请先核对")
      if (thread.activeRunId || thread.pendingRequestCount ||
          !["idle", "completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(thread.status))
        throw new T3Error("原会话正在运行或等待确认，请等本次运行结束后再续发图片")
    }
    await checkTools(link.t3ThreadId ? send : launch)
    if (imageGrant(db) !== grant) throw new T3Error("T3 授权已变更，请重新核对")
  }
  return { call, verify, grant }
}

function launchSettings(link: Binding, title: string) {
  const engine = link.dispatchEngine
  if (!engine || !link.dispatchCode || !link.dispatchProject || (link.dispatchWorktree && !link.dispatchBaseRef))
    throw new T3Error("无法核对主控、项目或工作树配置")
  const name = `[${link.dispatchCode}] ${title}`
  if (name.length > 512) throw new T3Error("带派发编号的会话标题超过 512 个字符，请缩短标题")
  return {
    projectId: link.dispatchProject, title: name, generateTitle: false,
    modelSelection: {
      instanceId: engine.providerInstanceId, model: engine.model,
      options: Object.fromEntries(engine.options.map(({ id, value }) => [id, value])),
    },
    workspaceStrategy: link.dispatchWorktree ? {
      type: "worktree", branch: link.dispatchBranch || "remy/" + link.dispatchCode,
      baseRef: link.dispatchBaseRef, startFromOrigin: false,
    } : { type: "root" },
  }
}

export async function deliverImages(
  c: Context, link: Binding, preview: HandoffPreview, reservedVersion: string,
  title: string, body: string, clientRequestId: string,
) {
  const { db } = c
  const message = link.t3ThreadId ? imageMarker(clientRequestId) + "\n\n" + body : body
  const settings = link.t3ThreadId ? { threadId: link.t3ThreadId } : launchSettings(link, title)
  const files = filesForUpload(db, preview, message)
  const attempt: ImageAttempt = {
    clientRequestId, threadId: link.t3ThreadId, previousRunId: link.latestRunId,
    stageRevision: preview.stream.stageRevision, attachments: files.map(({ upload }) => upload),
  }
  const checkCurrent = () => {
    if (previewHandoff(db, preview.taskId, link.streamId).version !== reservedVersion)
      throw new T3Error("交接内容、图片或绑定已变更，请刷新预览后重新核对")
  }
  const client = new Client({ name: "Remy", version: "1" })
  try {
    const { call, verify, grant } = await connect(db, client)
    await verify(link)
    checkCurrent()
    const attachments = []
    let submitted = false
    try {
      for (const { upload, bytes } of files) {
        const ticket = uploadTicket.parse(await call(prepare, { upload }))
        attachments.push({ ...upload, id: ticket.attachmentId })
        if (!/^\/api\/attachments\/upload\/[\w.-]+$/.test(ticket.relativeUrl))
          throw new T3Error("T3 图片上传地址无效")
        const url = new URL(ticket.relativeUrl, grant.origin)
        if (url.pathname !== ticket.relativeUrl || (ticket.uploadUrl && ticket.uploadUrl !== url.href))
          throw new T3Error("T3 图片上传地址与已授权的本机服务不一致")
        const response = await fetch(url, {
          method: "POST", body: bytes, redirect: "error", signal: AbortSignal.timeout(timeoutMs()),
          headers: { Authorization: "Bearer " + grant.token, "Content-Type": upload.mimeType },
        })
        if (response.status === 401 || response.status === 403) {
          revokeImageGrant(db, grant)
          throw new T3Error("T3 图片上传权限已失效，请重新授权")
        }
        if (!response.ok) throw new T3Error(`图 ${attachments.length} 上传失败，请核对 T3 后重试`)
      }
      await verify(link)
      withTransaction(db, () => {
        checkCurrent()
        event(c, "t3.image_pending", preview.taskId, attempt, link.streamId, link.id)
      })
      submitted = true
      const result = await call(link.t3ThreadId ? send : launch, { ...settings, message, clientRequestId, attachments })
      if (link.t3ThreadId) {
        if (sent.parse(result).threadId !== link.t3ThreadId) throw new T3Error("T3 返回了其他会话")
        return link.t3ThreadId
      }
      const thread = launched.parse(result)
      if (thread.projectId !== link.dispatchProject) throw new T3Error("T3 返回了其他项目的会话")
      return thread.threadId
    } catch (error) {
      if (submitted && error instanceof Rejected) {
        event(c, "t3.image_rejected", preview.taskId, { clientRequestId }, link.streamId, link.id)
        submitted = false
      }
      // A timed-out write may already own the files. Only discard known unsent uploads.
      if (!submitted)
        await Promise.allSettled(attachments.map(({ id }) => call(discard, { attachmentId: id })))
      throw error
    }
  } catch (error) {
    if (error instanceof T3Error) throw error
    imageGrant(db)
    throw new T3Error("T3 附件服务未响应或返回格式不正确，请核对本机连接和版本")
  } finally {
    await client.close().catch(() => {})
  }
}
