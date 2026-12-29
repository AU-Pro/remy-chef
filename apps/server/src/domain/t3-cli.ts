import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { promisify } from "node:util"
import { isAbsolute, join } from "node:path"
import {
  normalizeT3Engine, stages, stageNames, T3Engine, T3EngineOption, ThreadMessages,
  type HandoffPreview, type ThreadMessageLimit,
} from "@remy/shared"
import { z } from "zod"
import { root, type DB } from "../db"
import { resolveMedia } from "./media"
import { conflict, invalid } from "./model"

export class T3Error extends Error {}
export class T3EnvironmentError extends T3Error {}

export const timeoutMs = () => Number(process.env.REMY_T3_TIMEOUT_MS || 30000)

function diagnostic(stderr: string) {
  // Never retain the process error, argv or stderr, even in activity events.
  if (/option|argument|parameter|flag|参数|选项/i.test(stderr)) return "T3 参数无效，请检查模型选项"
  if (/model|provider|模型|提供方/i.test(stderr)) return "模型或提供方不可用，请修改主控选择"
  if (/project|workspace|项目/i.test(stderr)) return "T3 项目配置无效，请核对项目设置"
  return "T3 命令失败，请核对本机连接和项目配置"
}

export function t3Command(args: string[], input?: string, signal?: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.env.REMY_T3_BIN || "t3",
      args,
      {
        timeout: timeoutMs(),
        maxBuffer: 8 * 1024 * 1024,
        encoding: "utf8",
        signal,
      },
      (error, stdout, stderr) => {
        if (error) {
          const message =
            error.code === "ENOENT"
              ? "找不到 T3 CLI，请检查安装路径"
              : error.killed
                ? "T3 响应超时"
                : diagnostic(stderr)
          reject(new T3Error(message))
          return
        }
        try {
          resolve(JSON.parse(stdout))
        } catch {
          reject(new T3Error("T3 未返回有效 JSON"))
        }
      },
    )
    // An early exit closes stdin before execFile can classify the actual failure.
    child.stdin?.on("error", () => {})
    child.stdin?.end(input)
  })
}

function cli(args: string[], input?: string, signal?: AbortSignal) {
  return t3Command(["thread", ...args], input, signal)
}

export const identifier = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.:-]*$/)
export function userdata(file: string) {
  const home = process.env.T3CODE_HOME || join(homedir(), ".t3")
  return readFileSync(join(home, "userdata", file), "utf8")
}

function environmentFromFile() {
  let actual
  try {
    actual = identifier.parse(userdata("environment-id").trim())
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw new T3EnvironmentError("无法读取本机 T3 环境，请打开 T3 并核对配置")
  }
  return actual
}

export function localEnvironment(expected: string | null) {
  const actual = environmentFromFile()
  if (!actual) throw new T3EnvironmentError("无法读取本机 T3 环境，请打开 T3 并核对配置")
  if (expected && expected !== actual) throw new T3EnvironmentError("T3 环境标识与本机环境不一致")
  return actual
}

const reference = z.object({
  threadId: identifier,
  projectId: identifier.nullish(),
  title: z.string().optional(),
  environmentId: identifier.nullish(),
  link: z.string().nullish(),
})
const pullRequest = z.union([z.string(), z.object({ url: z.string().optional() })])
const snapshot = reference.extend({
  status: z.string().min(1),
  branch: z.string().nullish(),
  worktreePath: z.string().nullish(),
  latestRunId: z.string().nullish(),
  activeRunId: z.string().nullish(),
  pendingRequestCount: z.number().int().nonnegative().nullish(),
  pendingApproval: z.boolean().optional(),
  pullRequests: z.array(pullRequest).nullish(),
  linkedPullRequest: pullRequest.nullish(),
})

function linkedEnvironment(ref: z.infer<typeof reference>) {
  // v0.1.15 returns an HTTPS URL. Older CLI versions wrapped t3-thread in Markdown.
  const url = ref.link?.replace(/^\[.*\]\((\S+)\)$/s, "$1")
  const matches = url?.match(
    /^(?:https:\/\/app\.t3\.codes\/threads|t3-thread:\/\/v2|t3code:\/\/threads)\/([\w.-]+)\/([\w.:%-]+)\/?$/,
  )
  // T3 starts CLI threads as "mcp:<uuid>" and escapes the colon in the URL.
  return matches && matches[2].replace(/%3a/gi, ":") === ref.threadId ? matches[1] : null
}

export function threadEnvironment(ref: z.infer<typeof reference>) {
  const fromLink = linkedEnvironment(ref)
  if (ref.environmentId && fromLink && ref.environmentId !== fromLink)
    throw new T3EnvironmentError("T3 会话环境与链接不一致，请先核对本机环境")
  return ref.environmentId ?? fromLink
}

async function projectThreads(project: string) {
  const result = z.array(reference).safeParse(await cli(["list", "--project", project, "--json"]))
  if (!result.success) throw new T3Error("无法读取 T3 会话列表")
  if (!isAbsolute(project) && result.data.some((thread) => thread.projectId && thread.projectId !== project))
    throw new T3Error("T3 项目配置无效，请核对项目设置")
  return result.data
}

// Use the resolved project ID. A directory may match a different parent project in the CLI.
export async function verifyTarget(project: string, expected: string | null, retryCode?: string) {
  const environments = new Set<string>()
  const local = environmentFromFile()
  if (local) environments.add(local)
  const threads = await projectThreads(project)
  for (const thread of threads) {
    const environment = threadEnvironment(thread)
    if (environment) environments.add(environment)
  }
  if (environments.size !== 1) return invalid("无法确认唯一的 T3 环境，请先核对本机环境")
  const [actual] = environments
  if (expected && expected !== actual) return invalid("T3 环境标识与本机环境不一致，请检查项目设置")
  if (retryCode && threads.some((thread) => !thread.title?.trim() || thread.title.startsWith("[" + retryCode + "]")))
    conflict("原派发记录已变化，请重新同步核对")
  return actual
}

export async function checkBranch(branch: string) {
  if (branch === "HEAD" || branch === "@") return invalid("请填写有效的 Git 分支名")
  try {
    // Check a literal ref. --branch can expand @{-1} against Remy's own checkout.
    await promisify(execFile)("git", ["check-ref-format", "refs/heads/" + branch])
  } catch {
    return invalid("请填写有效的 Git 分支名，并确认已安装 Git")
  }
}

export async function checkWorktreeBase(root: string, folders: { path: string }[], baseRef: string) {
  // A Git project uses its own base. A folder-only project can span repositories
  // with different branches, so the ref must exist in at least one tracked checkout.
  const directories = existsSync(join(root, ".git")) ? [root] : folders.map(({ path }) => path)
  for (const cwd of directories) {
    if (!isAbsolute(cwd)) continue
    try {
      // Pin .git so Git cannot discover an unrelated checkout above the target.
      await promisify(execFile)("git", ["rev-parse", "--verify", "--quiet", "--end-of-options", baseRef + "^{commit}"], {
        cwd, env: { ...process.env, GIT_DIR: ".git", GIT_NO_LAZY_FETCH: "1" }, timeout: timeoutMs(),
      })
      return
    } catch {
      // Other tracked repositories may have the requested branch.
    }
  }
  throw new T3Error("无法在本机 T3 项目中确认工作树起点，请核对分支、标签或提交号")
}

export async function findThread(project: string, code: string, environment: string | null) {
  const threads = await projectThreads(project)
  for (const thread of threads) {
    const actual = threadEnvironment(thread)
    if (actual && environment && actual !== environment)
      throw new T3EnvironmentError("T3 会话列表与原派发环境不一致")
  }
  const matches = threads.filter((thread) => thread.title?.startsWith(`[${code}]`))
  if (matches.length > 1) throw new T3Error("多个会话使用了同一派发编号，请在 T3 中核对")
  if (threads.some((thread) => !thread.title?.trim()))
    throw new T3Error("T3 会话标题不完整，无法核对派发编号")
  return matches[0]
}

export async function startThread(
  project: string,
  code: string,
  baseRef: string | null,
  branch: string | null,
  title: string,
  input: string,
  engine: T3Engine,
) {
  const value = await cli(
    [
      "start",
      "--json",
      "--provider",
      engine.providerInstanceId,
      "--model",
      engine.model,
      ...engine.options.flatMap(({ id, value }) => ["--option", id + "=" + value]),
      ...(baseRef ? ["--worktree", baseRef, "--branch", branch || "remy/" + code] : []),
      "--title",
      `[${code}] ${title}`,
      project,
      "-",
    ],
    input,
  )
  const result = z
    .union([
      reference,
      z.object({ thread: reference }).transform((v) => v.thread),
      identifier.transform((threadId) => ({ threadId, projectId: undefined })),
    ])
    .safeParse(value)
  if (!result.success) throw new T3Error("未收到 T3 会话编号")
  return result.data
}

export async function sendThread(id: string, input: string) {
  await cli(["send", "--json", id, "-"], input)
}

const transcript = ThreadMessages.extend({
  messages: z.array(ThreadMessages.shape.messages.element.extend({
    attachments: z.array(z.object({
      name: z.string(), mimeType: z.string(), sizeBytes: z.number(),
    })).optional(),
  })),
  thread: reference.extend({ projectId: z.string().min(1) }),
  error: z.null(),
})

export async function showThreadMessages(
  id: string,
  environment: string,
  project: string | null,
  limit: ThreadMessageLimit,
  signal?: AbortSignal,
  receipt?: { marker: string; attachments: { name: string; mimeType: string; sizeBytes: number }[]; confirmed: boolean },
): Promise<ThreadMessages> {
  if (!identifier.safeParse(id).success || !identifier.safeParse(environment).success)
    throw new T3Error("无法核对 T3 绑定")
  const result = transcript.safeParse(await cli(["show", "--messages", limit, "--json", id], undefined, signal))
  if (!result.success) throw new T3Error("无法读取 T3 对话")
  const { thread, messages } = result.data
  // A directory is a valid dispatch target, but is not the project ID returned by show.
  if (thread.threadId !== id || (project && !isAbsolute(project) && thread.projectId !== project))
    throw new T3Error("T3 会话与绑定不符")
  // Unlike status sync, a transcript requires positive evidence of the environment.
  // If both forms are present they must agree.
  const fromLink = linkedEnvironment(thread)
  if ((thread.environmentId ?? fromLink) !== environment || (thread.link && fromLink !== environment))
    throw new T3Error("无法核对 T3 环境")
  if (receipt) {
    const matches = messages.filter(({ role, text }) => role === "user" && text.split(/\r?\n/).includes(receipt.marker))
    if (matches.length !== 1) throw new T3Error("无法定位本次续发的用户消息")
    const files = matches[0].attachments
    // T3 0.1.17 returns text only. A human can fill that gap, never override a mismatch.
    if (!files) {
      if (!receipt.confirmed) throw new T3Error("请到原会话核对本次续发的图片")
    } else if (files.length !== receipt.attachments.length || files.some((file, i) => {
      const expected = receipt.attachments[i]
      return file.name !== expected.name || file.mimeType !== expected.mimeType || file.sizeBytes !== expected.sizeBytes
    })) throw new T3Error("本次续发的附件不匹配")
  }
  return { messages: messages.slice(-Number(limit)).map(({ role, text }) => ({ role, text })) }
}

const identity = reference.partial()
const selection = z.object({
  providerInstanceId: z.string(),
  model: z.string(),
  options: z.union([
    z.record(z.string(), z.unknown()).transform((items) =>
      Object.entries(items).map(([id, value]) => ({ id, value }))),
    z.array(z.object({ id: z.string(), value: z.unknown() })),
  ]).default([]),
})
const configuration = identity.extend({
  thread: identity.extend({ modelSelection: selection.optional() }).optional(),
  modelSelection: selection.optional(),
  error: z.null().optional(),
})

export async function showThreadEngine(
  id: string,
  environment: string,
  project: string | null,
  signal: AbortSignal,
): Promise<T3Engine | null> {
  if (!identifier.safeParse(id).success || !identifier.safeParse(environment).success) return null
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(Math.min(timeoutMs(), 2500))])
  const result = configuration.safeParse(await cli(["configure", "--json", id], undefined, deadline))
  if (!result.success) return null
  const config = result.data
  const model = config.modelSelection ?? config.thread?.modelSelection
  if (!model) return null

  const matches = (ref: z.infer<typeof identity>) =>
    (!ref.threadId || ref.threadId === id) &&
    (!ref.environmentId || ref.environmentId === environment) &&
    (!ref.link || linkedEnvironment({ ...ref, threadId: id }) === environment) &&
    (!project || isAbsolute(project) || !ref.projectId || ref.projectId === project)
  if (!matches(config) || (config.thread && !matches(config.thread))) return null
  const ref = config.thread ?? config
  if (!ref.threadId || !(ref.environmentId || ref.link)) {
    const show = z.object({ thread: reference, error: z.null().optional() })
      .safeParse(await cli(["show", "--messages", "0", "--json", id], undefined, deadline))
    if (!show.success || !matches(show.data.thread) || threadEnvironment(show.data.thread) !== environment)
      return null
  }
  const options = model.options
    .filter(({ id }) => T3EngineOption.shape.id.safeParse(id).success)
    .map(({ id, value }) => ({
      id,
      value: typeof value === "boolean" || typeof value === "number" ? String(value) : value,
    }))
  const engine = T3Engine.safeParse({
    providerInstanceId: model.providerInstanceId, model: model.model, options, workflowMode: "inherit",
  })
  return engine.success ? normalizeT3Engine(engine.data) : null
}

export async function showThread(id: string, project: string | null) {
  const result = z
    .object({ thread: snapshot })
    .safeParse(await cli(["show", "--messages", "0", "--json", id]))
  if (!result.success || result.data.thread.threadId !== id)
    throw new T3Error("T3 返回的会话状态无效")
  const thread = result.data.thread
  if (project && !isAbsolute(project) && thread.projectId && thread.projectId !== project)
    throw new T3Error("T3 会话与原项目不一致")
  const pullRequests = new Set<string>()
  for (const pr of [...(thread.pullRequests ?? []), thread.linkedPullRequest]) {
    const url = typeof pr === "string" ? pr : pr?.url
    if (url && /^https?:\/\//i.test(url) && URL.canParse(url)) pullRequests.add(url)
  }
  const approval =
    thread.pendingApproval || ["awaiting_approval", "pending_approval"].includes(thread.status)
  return {
    environmentId: threadEnvironment(thread),
    runStatusRaw: thread.status,
    activeRunId: thread.activeRunId,
    latestRunId: thread.latestRunId ?? thread.activeRunId ?? null,
    pendingRequestCount: Math.max(thread.pendingRequestCount ?? 0, approval ? 1 : 0),
    branch: thread.branch ?? null,
    worktreePath: thread.worktreePath ?? null,
    pullRequests: [...pullRequests],
  }
}

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

function attachedImages(db: DB, { media, destination }: HandoffPreview) {
  if (!media.length) return ""
  let local = !destination?.environment
  if (destination?.environment) {
    try {
      local = localEnvironment(null) === destination.environment
    } catch {
      // A bound environment must be positively identified before sharing paths.
      local = false
    }
  }
  const lines = media.map(({ url }) => local ? url + " → " + (resolveMedia(db, url) ?? "文件缺失") : url)
  return [
    local ? "附带图片（本机文件，可直接用读图工具查看）" : "附带图片（仅列出 URL）",
    lines.join("\n"),
    "请结合正文中对应的图片理解需求。回报时使用图片 URL。",
  ].join("\n\n")
}

export function handoff(db: DB, preview: HandoffPreview, message?: string) {
  const { taskId, stream, sections } = preview
  const file = db.location()
  if (!file) return invalid("向 T3 派发需要文件数据库，内存库无法跨进程回报")
  const agent = import.meta.url.endsWith(".mjs")
    ? "node " + quote(join(root, "apps/server/dist/agent.mjs"))
    : "node --import tsx " + quote(join(root, "apps/server/src/agent.ts"))
  const command = (action: string, input: object) =>
    `(cd ${quote(root)} && REMY_DB_PATH=${quote(file)} ${agent} ${action} ${quote(JSON.stringify(input))})`
  const current = stages.indexOf(stream.stage)
  const reports = stages.slice(current + 1, -1).map((toStage, index) =>
    command("stage report", {
      taskId,
      streamId: stream.id,
      roundNo: stream.roundNo,
      expectedStageRevision: stream.stageRevision + index,
      eventId: randomUUID(),
      toStage,
      summary: `已完成${stageNames[stages[current + index]]}，进入${stageNames[toStage]}`,
    }),
  )
  return [
    ...sections.map(({ heading, content }) => heading + "：" + content),
    `本次需求：${message || "请按卡片标题、详情和本次执行范围开展工作。"}`,
    `当前执行线 ${stream.id}，第 ${stream.roundNo} 轮，阶段 ${stream.stage}，版本 ${stream.stageRevision}。`,
    "请按上述 Task 和本次执行范围开始工作。上游信息只作背景，不要执行其他任务。",
    stream.kind === "batch"
      ? "仅执行本批次。测试通过后提交 human_accept，表示可交付主线整合。"
      : "全部必需批次交付并完成主线整合测试后，才可提交 human_accept。",
    "只有用户能验收、退回、合并和归档。逐阶段完成工作后分别回报，严禁提前或批量运行命令。",
    "将 summary 替换为真实进展，可增加 evidence（测试结果、PR 或产物链接）。重试同一事件时保持参数和 eventId 不变。",
    "遇到版本冲突时先读取最新执行线，再更新轮次和版本：",
    command("nodes show", { nodeId: taskId }),
    ...reports,
    preview.images.length && `参考图按附件顺序编号。图 1 对应第 1 个附件，依次类推，共 ${preview.images.length} 张。正文插图不参与编号。`,
    attachedImages(db, preview),
  ]
    .filter(Boolean)
    .join("\n\n")
}
