import { artAssets } from "./art-assets.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { request } from "node:http"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = fileURLToPath(new URL("../", import.meta.url))
mkdirSync(join(root, ".remy-tools"), { recursive: true })
const dir = mkdtempSync(join(root, ".remy-tools", "production-"))
const server = spawn(
  process.execPath,
  [
    "--disable-warning=ExperimentalWarning",
    join(root, "apps/server/dist/index.mjs"),
  ],
  {
    cwd: dirname(root),
    env: {
      ...process.env,
      REMY_DB_PATH: join(dir, "smoke.sqlite"),
      REMY_PORT: "0",
    },
    stdio: ["ignore", "pipe", "inherit"],
  },
)
const stopped = once(server, "exit")
try {
  const port = await new Promise((resolve, reject) => {
    let log = ""
    server.stdout.on("data", (c) => {
      log += c
      const m = log.match(/127\.0\.0\.1:(\d+)/)
      if (m) resolve(Number(m[1]))
    })
    server.once("exit", () => reject(Error("生产服务启动失败")))
  })
  const origin = "http://127.0.0.1:" + port
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  )
  const upload = await fetch(origin + "/api/media", {
    method: "POST", body: png, headers: { origin, "content-type": "image/png" },
  })
  assert.equal(upload.status, 201)
  const { url } = await upload.json()
  assert.match(url, /^\/api\/media\/[0-9a-f-]{36}$/)
  const image = await fetch(origin + url)
  assert.equal(image.status, 200)
  assert.equal(image.headers.get("content-type"), "image/png")
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png)
  console.log("生产端图片上传和读取通过")
  const font = readdirSync(join(root, "apps/web/dist/assets")).find((n) =>
    n.endsWith(".woff2"),
  )
  for (const [path, status, type] of [
    ["/", 200, "text/html"],
    ["/board", 200, "text/html"],
    ["/canvas", 200, "text/html"],
    ["/guide", 200, "text/html"],
    ...artAssets.map(([path]) => ["/" + path, 200, "image/png"]),
    ["/assets/" + font, 200, "font/woff2"],
    ["/api/health", 200, "application/json"],
    ["/api/canvas?space=none", 200, "application/json"],
    ["/api/board?track=global&filter=all", 200, "application/json"],
    ["/api/drafts/seed_draft_1", 200, "application/json"],
    ["/api/pipeline?space=all", 200, "application/json"],
    ["/api/changes", 200, "application/json"],
    ["/api/cryo", 200, "application/json"],
    ["/api/tasks/seed_node_6/t3", 200, "application/json"],
    ["/api/nope", 404, "application/json"],
    ["/assets/missing.js", 404, "application/json"],
    ["/%2e%2e/%2e%2e/.remy-data/remy.sqlite", 404, "application/json"],
  ]) {
    const res = await new Promise((resolve, reject) => {
      const r = request({ host: "127.0.0.1", port, path }, (res) => {
        const chunks = []
        res.on("data", (c) => chunks.push(c))
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            type: res.headers["content-type"],
            body: Buffer.concat(chunks),
          }),
        )
      })
      r.on("error", reject)
      r.end()
    })
    assert.equal(res.status, status, path)
    assert.ok(res.type?.startsWith(type), path + " " + res.type)
    assert.ok(res.body.length)
    if (path === "/") assert.match(res.body.toString(), /<title>Remy/)
    if (path === "/api/health")
      assert.deepEqual(JSON.parse(res.body), { ok: true, version: "0.9.0" })
    if (path.startsWith("/api/canvas"))
      assert.ok(JSON.parse(res.body).nodes.length)
    if (path.startsWith("/api/board"))
      assert.equal(JSON.parse(res.body).columns.length, 5)
    if (path.startsWith("/api/drafts"))
      assert.equal(JSON.parse(res.body).title, "下周选题脑暴 · 读者痛点")
    if (path.startsWith("/api/pipeline"))
      assert.equal(JSON.parse(res.body).space, "all")
    if (path === "/api/changes")
      assert.equal(typeof JSON.parse(res.body).external, "number")
    if (path === "/api/cryo") {
      const cryo = JSON.parse(res.body)
      assert.ok(cryo.lastScanAt)
      assert.ok(cryo.nodes.length)
    }
    if (path === "/api/tasks/seed_node_6/t3") {
      const execution = JSON.parse(res.body)
      assert.equal(execution.streams[0].kind, "main")
      assert.deepEqual(execution.links, [])
    }
    if (status === 404)
      assert.equal(JSON.parse(res.body).error.code, "not_found")
    console.log("GET " + path + " → " + res.status + " " + res.type)
  }
} finally {
  server.kill("SIGTERM")
  await stopped
  rmSync(dir, { recursive: true })
  console.log("生产服务已停止，临时数据库已清理")
}
