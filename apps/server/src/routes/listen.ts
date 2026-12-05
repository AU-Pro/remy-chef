import { createServer } from "node:http"
import { getRequestListener } from "@hono/node-server"
import { createApp } from "./app"
import { localAuthority } from "../local"
import type { DB } from "../db"

export function listen(db: DB, port: number, dist?: string) {
  const handler = getRequestListener(createApp(db, dist).fetch)
  return createServer((req, res) => {
    // The adapter parses Host as a URL before Hono middleware runs.
    if (!localAuthority(req.headers.host ?? "")) {
      res.writeHead(403, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          error: { code: "forbidden", message: "仅接受本机请求" },
        }),
      )
      return
    }
    return handler(req, res)
  }).listen(port, "127.0.0.1")
}
