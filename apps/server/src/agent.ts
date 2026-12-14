import { readFileSync } from "node:fs"
import { z } from "zod"
import { openDatabase } from "./db"
import { agentError, agentTools } from "./agent-tools"

async function serve() {
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js")
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js")
  const db = openDatabase()
  const server = new McpServer({ name: "remy", version: "0.8.0" })
  for (const tool of agentTools) tool.register(server, db)
  server.server.onclose = () => db.close()
  await server.connect(new StdioServerTransport())
}

function cli(args: string[]) {
  if (!args.length || args[0] === "--help") {
    console.log("pnpm remy <命令> ['{...}' | - | --help]\npnpm remy mcp")
    for (const tool of agentTools) console.log(tool.command + "  " + tool.description)
    return
  }
  const tool = agentTools.find(({ command }) => {
    const parts = command.split(" ")
    return parts.every((part, i) => args[i] === part)
  })
  if (!tool) throw new Error("未知命令，请运行 pnpm remy --help")
  const rest = args.slice(tool.command.split(" ").length)
  if (rest.length > 1) throw new Error("参数应为一个 JSON 对象，或用 - 从标准输入读入")
  if (rest[0] === "--help") {
    console.log(JSON.stringify(z.toJSONSchema(tool.schema, { io: "input" }), null, 2))
    return
  }
  const raw = rest[0] === "-" ? readFileSync(0, "utf8") : rest[0] ?? "{}"
  const input = JSON.parse(raw)
  const db = openDatabase()
  try {
    console.log(JSON.stringify(tool.cli(db, input)))
  } finally {
    db.close()
  }
}

const args = process.argv.slice(2)
try {
  if (args[0] === "mcp") await serve()
  else cli(args)
} catch (error) {
  console.error(JSON.stringify(agentError(error)))
  process.exitCode = 1
}
