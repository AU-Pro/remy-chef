import { randomUUID } from "node:crypto"
import { realpathSync, statSync } from "node:fs"
import { isAbsolute } from "node:path"
import { z } from "zod"
import { conflict, Problem, stale } from "./model"
import { identifier, localEnvironment, t3Command, T3Error, userdata, verifyTarget } from "./t3-cli"

const projectList = z.object({
  projects: z.array(z.object({
    id: identifier,
    title: z.string(),
    workspaceRoot: z.string().refine(isAbsolute),
    archivedAt: z.string().nullish(),
    deletedAt: z.string().nullable(),
  })),
})

export function runtimeOrigin() {
  let url
  try {
    url = new URL(JSON.parse(userdata("server-runtime.json")).origin)
  } catch {
    throw new T3Error("无法读取本机 T3 服务地址，请打开 T3 后重试")
  }
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw new T3Error("T3 服务地址必须是本机回环 HTTP 地址")
  return url.origin
}

export function projectDirectory(path: string) {
  try {
    // Let the filesystem resolve symlinks before ".." and recover the volume's actual casing.
    if (isAbsolute(path) && statSync(path).isDirectory()) return realpathSync.native(path)
  } catch {
    // A project in T3 may refer to a directory that has since been removed.
  }
  return null
}

export type T3Target = { project: string; directory: string; environment: string }
type Selection = {
  id: string | null
  path: string | null
  environment: string | null
}
type Registration = { title: string; confirmed?: string; checkCurrent: () => void }

// A path handed to "thread start" can select a parent project. Even an unknown
// ID can be treated as a path by the CLI. Resolve both against T3 first.
export async function resolveProject(selection: Selection, registration?: Registration): Promise<T3Target> {
  if (registration?.confirmed) localEnvironment(selection.environment)
  const origin = runtimeOrigin()
  const directory = selection.path && projectDirectory(selection.path)
  if (selection.path && !directory) throw new T3Error("本机项目目录不可用")
  if (registration?.confirmed && registration.confirmed !== directory) stale()
  const session = await t3Command([
    "auth", "session", "issue", "--scope", "orchestration:read",
    ...(registration?.confirmed ? ["--scope", "orchestration:operate"] : []),
    "--ttl", "1m", "--json",
  ])
  const auth = z.object({ token: z.string().min(1) }).safeParse(session)
  if (!auth.success) throw new T3Error("未能获取 T3 临时授权")

  const token = auth.data.token
  async function request(command?: object) {
    // Never include CLI output, headers, or a server error body in a diagnostic.
    try {
      const response = await fetch(origin + (command ? "/api/projects/mutate" : "/api/projects"), {
        method: command ? "POST" : "GET",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: command ? JSON.stringify(command) : undefined,
        signal: AbortSignal.timeout(Number(process.env.REMY_T3_TIMEOUT_MS || 30000)),
        redirect: "error",
      })
      if (response.ok) return await response.json()
    } catch {
      // Treat an interrupted mutation as unknown. Never repeat the POST.
    }
    if (command) return conflict("注册结果尚未确认，请先在 T3 核对，再刷新预览")
    throw new T3Error("无法读取本机 T3 项目，请核对连接后重试")
  }

  async function match() {
    const result = projectList.safeParse(await request())
    if (!result.success) throw new T3Error("T3 项目列表格式无效")
    const id = selection.id
    const matches = result.data.projects.filter((p) =>
      !p.deletedAt && (id ? p.id === id : projectDirectory(p.workspaceRoot) === directory))
    if (matches.length > 1) throw new T3Error("多个 T3 项目匹配，请在高级设置中指定唯一的 T3 项目 ID")
    const project = matches[0]
    if (!project) {
      if (id) throw new T3Error("找不到该 T3 项目 ID，请核对项目设置")
      return null
    }
    if (project.archivedAt) throw new T3Error("该 T3 项目已归档，请先在 T3 核对")
    const root = id ? projectDirectory(project.workspaceRoot) : directory
    if (!root || (directory && directory !== root))
      throw new T3Error("T3 项目根目录不可用或与本机目录不一致，请核对项目设置")
    const environment = registration
      ? await verifyTarget(project.id, selection.environment)
      : localEnvironment(selection.environment)
    return { project: project.id, directory: root, environment }
  }

  const target = await match()
  if (target) return target
  if (!registration || !directory) throw new T3Error("未找到原派发目录对应的 T3 项目")
  registration.checkCurrent()
  if (!registration.confirmed) {
    throw new Problem(409, "t3_project_unregistered", "此目录尚未注册到 T3", { directory })
  }
  const projectId = randomUUID()
  await request({
    type: "project.create", commandId: randomUUID(), projectId,
    title: registration.title, workspaceRoot: directory, createWorkspaceRootIfMissing: false,
  })
  const created = await match()
  if (created?.project !== projectId) return conflict("无法核对刚注册的项目，请检查 T3 后刷新预览")
  return created
}
