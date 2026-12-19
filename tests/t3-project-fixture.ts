import { once } from "node:events"
import { mkdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import type { TestContext } from "node:test"

type Project = {
  id: string
  title: string
  workspaceRoot: string
  deletedAt: string | null
  archivedAt?: string | null
}

export async function fakeProjects(t: TestContext, dir: string, environment: string) {
  const data = join(dir, "userdata")
  mkdirSync(data)
  writeFileSync(join(data, "environment-id"), environment)
  const registry = {
    projects: [{ id: "project-1", title: "演练", workspaceRoot: dir, deletedAt: null }] as Project[],
    reads: 0,
    redirects: 0,
    commands: [] as Record<string, string>[],
    onRead: () => {},
    status: 200,
    register: true,
  }
  const server = createServer(async (req, res) => {
    const auth = req.headers.authorization
    if (!["Bearer fake-read", "Bearer fake-operate"].includes(auth ?? "")) return res.writeHead(401).end()
    if (req.url === "/redirect") registry.redirects++
    if (req.url === "/api/projects" && req.method === "GET") {
      registry.reads++
      registry.onRead()
      if (registry.status !== 200)
        return res.writeHead(registry.status, { Location: "/redirect" }).end(auth)
      res.end(JSON.stringify({ projects: registry.projects }))
    } else if (req.url === "/api/projects/mutate" && req.method === "POST" && auth === "Bearer fake-operate") {
      let body = ""
      for await (const chunk of req) body += chunk
      const command = JSON.parse(body)
      registry.commands.push(command)
      const project = { id: command.projectId, title: command.title, workspaceRoot: command.workspaceRoot, deletedAt: null }
      if (registry.register) registry.projects.push(project)
      res.end(JSON.stringify(project))
    } else res.writeHead(404).end()
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => { server.close() })
  const address = server.address()
  if (!address || typeof address === "string") throw Error("本机测试服务未启动")
  writeFileSync(join(data, "server-runtime.json"), JSON.stringify({ origin: "http://127.0.0.1:" + address.port }))
  return registry
}

export const fakeAuth = `
if (process.argv[2] === "auth") {
  const scopes = process.argv.includes("orchestration:operate") ? ["--scope", "orchestration:operate"] : []
  const args = ["auth", "session", "issue", "--scope", "orchestration:read", ...scopes, "--ttl", "1m", "--json"]
  if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(args)) process.exit(1)
  console.log(JSON.stringify({ token: scopes.length ? "fake-operate" : "fake-read" }))
  return
}
`
