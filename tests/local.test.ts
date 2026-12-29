import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { request } from "node:http"
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { createRequire } from "node:module"
import { createApp } from "../apps/server/src/routes/app"
import { listen } from "../apps/server/src/routes/listen"
import { openDatabase, root } from "../apps/server/src/db"
import { setup, snapshot, temp } from "./support"

function localRequest(
  port: number,
  path: string,
  method = "GET",
  headers: Record<string, string> = { host: "127.0.0.1:" + port },
) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      { hostname: "127.0.0.1", port, path, method, headers },
      (res) => {
        let body = ""
        res.on("data", (d) => (body += d))
        res.on("end", () => resolve({ status: res.statusCode!, body }))
      },
    )
    req.on("error", reject)
    req.end()
  })
}

describe("1 · 本机访问与静态隔离", () => {
  it("从 apps/web 构建时在清空 dist 前保护仓库根目录相对路径的数据库及图片", (t) => {
    // Use a disposable workspace so even a regression can only empty the fixture.
    const workspace = temp()
    t.after(() => rmSync(workspace, { recursive: true }))
    const web = join(workspace, "apps/web")
    const server = join(workspace, "apps/server/src")
    const data = join(web, "dist/data")
    mkdirSync(join(data, "media"), { recursive: true })
    mkdirSync(server, { recursive: true })
    for (const name of ["pnpm-workspace.yaml", "package.json", "apps/web/package.json",
      "apps/server/src/local.ts", "apps/web/vite.config.ts"])
      copyFileSync(join(root, name), join(workspace, name))
    symlinkSync(join(root, "apps/web/node_modules"), join(web, "node_modules"))
    writeFileSync(join(web, "index.html"), "build test")
    writeFileSync(join(data, "remy.data"), "database")
    writeFileSync(join(data, "media/shot.png"), "image")
    for (const path of ["apps/web/dist/data/remy.data", "dist/data/remy.data"]) {
      const result = spawnSync(process.execPath, [
        "--input-type=module", "-e",
        'import { build } from "vite"; await build({ build: { emptyOutDir: true } })',
      ], { cwd: web, env: { ...process.env, REMY_DB_PATH: path }, encoding: "utf8" })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /Vite outDir 与 Remy 数据库或图片目录重叠/)
      assert.equal(readFileSync(join(data, "remy.data"), "utf8"), "database")
      assert.equal(readFileSync(join(data, "media/shot.png"), "utf8"), "image")
    }
  })

  it("真实 HTTP 拒绝伪造 Host、跨站和缺失 Origin，保证整库不变", async (t) => {
    const { db } = setup(t, true),
      dir = temp(),
      dist = join(dir, "dist")
    mkdirSync(dist)
    writeFileSync(join(dist, "index.html"), "Remy test")
    writeFileSync(join(dir, "private.sqlite"), "marker-273")
    symlinkSync(join(dir, "private.sqlite"), join(dist, "leak.txt"))
    mkdirSync(join(dist, ".remy-data"))
    writeFileSync(join(dist, ".remy-data", "notes.txt"), "marker-273")
    symlinkSync(
      join(dist, ".remy-data", "notes.txt"),
      join(dist, "indirect.txt"),
    )
    const server = listen(db, 0, dist)
    await once(server, "listening")
    t.after(async () => {
      await new Promise<void>((r) => server.close(() => r()))
      rmSync(dir, { recursive: true })
    })
    const addr = server.address()
    assert.ok(addr && typeof addr !== "string")
    assert.equal(addr.address, "127.0.0.1")
    const host = "127.0.0.1:" + addr.port
    const http = (
      path: string,
      method = "GET",
      headers?: Record<string, string>,
    ) => localRequest(addr.port, path, method, headers)
    const before = snapshot(db)
    for (const origin of [
      "https://outside.example",
      "null",
      "http://localhost:5173/",
      "http://127.0.0.1:5173.evil",
      undefined,
    ])
      assert.equal(
        (
          await http(
            "/api/seed/clear",
            "POST",
            origin ? { host, origin } : { host },
          )
        ).status,
        403,
      )
    for (const host of [
      "example.net",
      "127.0.0.1.example",
      "localhost:65536",
      "localhost:0",
      "127.1",
    ])
      for (const path of ["/", "/api/health"])
        assert.equal((await http(path, "GET", { host })).status, 403)
    assert.deepEqual(snapshot(db), before)
    assert.equal((await http("/")).body, "Remy test")
    for (const path of [
      "/../private.sqlite",
      "/%2e%2e/private.sqlite",
      "/%252e%252e%252fprivate.sqlite",
      "/.remy-data/remy.sqlite",
      "/leak.txt",
      "/indirect.txt",
      "/missing.js",
      "/api/nope",
    ]) {
      const res = await http(path)
      assert.equal(res.status, 404, path)
      assert.ok(!res.body.includes("marker-273"))
    }
    assert.equal(
      (
        await http("/api/seed/clear", "POST", {
          host,
          origin: "http://" + host,
        })
      ).status,
      200,
    )
    for (const origin of ["http://localhost:5173", "http://127.0.0.1:4310"])
      assert.equal(
        (await http("/api/seed/reload", "POST", { host, origin })).status,
        200,
      )
  })
  it("Vite 开发服务绑定回环地址并拒读私有数据目录", async (t) => {
    const dir = temp(),
      privateDir = join(dir, ".remy-data"),
      marker = join(privateDir, "marker.txt")
    mkdirSync(privateDir)
    writeFileSync(marker, "private development marker")
    const webRoot = join(root, "apps/web")
    const { createServer } = createRequire(join(webRoot, "package.json"))(
      "vite",
    )
    const vite = await createServer({
      root: webRoot,
      // These tests turn off dependency discovery. Sharing the running
      // workbench cache makes its optimized modules return HTTP 504.
      cacheDir: join(dir, "vite-cache"),
      configFile: join(webRoot, "vite.config.ts"),
      logLevel: "silent",
      server: { port: 0, strictPort: false },
      optimizeDeps: { noDiscovery: true },
    })
    t.after(async () => {
      await vite.close()
      rmSync(dir, { recursive: true })
    })
    await vite.listen()
    const address = vite.httpServer.address()
    assert.equal(address.address, "127.0.0.1")
    for (const host of [
      "foreign.example",
      "sub.localhost",
      "192.0.2.1",
      "localhost:65536",
    ])
      for (const path of ["/", "/board", "/brand/remy-icon.png", "/api/health"])
        assert.equal(
          (await localRequest(address.port, path, "GET", { host })).status,
          403,
          host + path,
        )
    for (const host of ["localhost", "127.0.0.1:" + address.port])
      assert.equal(
        (await localRequest(address.port, "/", "GET", { host })).status,
        200,
      )
    const res = await fetch(
      "http://127.0.0.1:" + address.port + "/@fs" + marker,
    )
    assert.equal(res.status, 403)
    assert.doesNotMatch(await res.text(), /private development marker/)
  })
  it("开发与生产静态目录均拒读当前自定义数据库及三个附属文件", async (t) => {
    const staging = temp(),
      dir = join(staging, "public"),
      path = join(dir, "workspace.data")
    mkdirSync(dir)
    const previous = process.env.REMY_DB_PATH
    process.env.REMY_DB_PATH = path
    const db = openDatabase()
    t.after(() => {
      db.close()
      if (previous === undefined) delete process.env.REMY_DB_PATH
      else process.env.REMY_DB_PATH = previous
      rmSync(staging, { recursive: true })
    })
    // WAL mode creates -wal and -shm. Supply a journal marker for the alternate mode.
    writeFileSync(path + "-journal", "private journal marker")
    mkdirSync(join(dir, "media"))
    writeFileSync(join(dir, "media", "private.png"), "private image")
    symlinkSync(join(dir, "media", "private.png"), join(dir, "copy.png"))
    symlinkSync(path, join(dir, "alias.txt"))
    writeFileSync(join(dir, "public.txt"), "public")
    const server = listen(db, 0, dir)
    await once(server, "listening")
    const addr = server.address()
    assert.ok(addr && typeof addr !== "string")
    const webRoot = join(root, "apps/web")
    const vite = await createRequire(join(webRoot, "package.json"))(
      "vite",
    ).createServer({
      root: webRoot,
      cacheDir: join(staging, "vite-cache"),
      publicDir: dir,
      configFile: join(webRoot, "vite.config.ts"),
      server: { port: 0, strictPort: false },
      logLevel: "silent",
      optimizeDeps: { noDiscovery: true },
    })
    try {
      await vite.listen()
      const devPort = vite.httpServer.address().port
      const output = join(staging, "dist")
      await createRequire(join(webRoot, "package.json"))("vite").build({
        root: webRoot,
        publicDir: dir,
        configFile: join(webRoot, "vite.config.ts"),
        logLevel: "silent",
        build: { outDir: output },
      })
      assert.equal(readFileSync(join(output, "public.txt"), "utf8"), "public")
      assert.deepEqual(
        readdirSync(output).filter(
          (name) => name.startsWith("workspace.data") || ["alias.txt", "copy.png", "media"].includes(name),
        ),
        [],
      )
      for (const port of [devPort, addr.port]) {
        assert.equal((await localRequest(port, "/public.txt")).body, "public")
        for (const name of [
          "workspace.data",
          "workspace.data-wal",
          "workspace.data-shm",
          "workspace.data-journal",
          "alias.txt",
          "copy.png",
          "media/private.png",
        ]) {
          assert.equal((await localRequest(port, "/" + name)).status, 404, name)
          if (port === devPort)
            assert.equal(
              (await localRequest(port, "/@fs" + dir + "/" + name)).status,
              404,
              name,
            )
        }
      }
    } finally {
      await vite.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
  it("开发和生产入口使用相同本机绑定，接受默认及临时端口", async (t) => {
    const dir = temp()
    t.after(() => rmSync(dir, { recursive: true }))
    const localRequire = createRequire(join(root, "apps/server/package.json"))
    const bundle = join(dir, "entry.mjs")
    await localRequire("esbuild").build({
      entryPoints: [join(root, "apps/server/src/index.ts")],
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
      outfile: bundle,
    })
    const migrations = join(root, "apps/server/src/db")
    for (const name of readdirSync(migrations).filter((name) => name.endsWith(".sql")))
      copyFileSync(join(migrations, name), join(dir, name))
    for (const [production, useDefaultPort] of [
      [false, true],
      [false, false],
      [true, false],
    ]) {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        REMY_DB_PATH: join(
          dir,
          (production ? "prod" : useDefaultPort ? "dev-default" : "dev") +
            ".sqlite",
        ),
      }
      delete env.REMY_PORT
      delete env.TSX_TSCONFIG_PATH
      if (!useDefaultPort) env.REMY_PORT = "0"
      const proc = spawn(
        process.execPath,
        production
          ? [bundle]
          : [
              "--import",
              createRequire(join(root, "package.json")).resolve("tsx"),
              join(root, "apps/server/src/index.ts"),
            ],
        { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] },
      )
      const end = once(proc, "exit")
      let output = ""
      try {
        const port = await new Promise<number>((resolve, reject) => {
          proc.stdout.on("data", (chunk) => {
            output += chunk
            const m = output.match(/127\.0\.0\.1:(\d+)/)
            if (m) resolve(Number(m[1]))
          })
          proc.stderr.on("data", (chunk) => (output += chunk))
          proc.once("exit", () => reject(Error(output)))
        })
        if (useDefaultPort) assert.equal(port, 4310)
        const result = await fetch("http://127.0.0.1:" + port + "/api/health")
        assert.equal(result.status, 200)
      } catch (error) {
        if (
          !useDefaultPort ||
          !/EADDRINUSE:.*127\.0\.0\.1:4310\b/.test(String(error))
        )
          throw error
        t.diagnostic("默认端口 4310 已被占用，开发入口的实际请求使用临时端口验证")
      } finally {
        proc.kill("SIGTERM")
        await end
      }
    }
  })
})

it("外部数据库和图片不经 Vite 别名、软链接、@fs 或构建副本泄露，危险输出目录保持原样", async (t) => {
  const dir = temp()
  const source = join(dir, "私有 数据")
  const path = join(source, "custom.data")
  const media = join(source, "media")
  const image = join(media, "preview.png")
  const publicDir = join(dir, "public")
  const outDir = join(dir, "dist")
  const aliasDir = join(dir, "source-alias")
  const original = process.env.REMY_DB_PATH
  process.env.REMY_DB_PATH = path
  const db = openDatabase()
  t.after(() => {
    db.close()
    if (original === undefined) delete process.env.REMY_DB_PATH
    else process.env.REMY_DB_PATH = original
    rmSync(dir, { recursive: true })
  })
  mkdirSync(media)
  mkdirSync(publicDir)
  writeFileSync(image, "secret image")
  writeFileSync(join(publicDir, "public.txt"), "visible")
  symlinkSync(path, join(publicDir, "db.txt"))
  symlinkSync(media, join(publicDir, "images"))
  symlinkSync(image, join(publicDir, "preview.png"))
  symlinkSync(source, aliasDir)
  const app = createApp(db, publicDir)
  const webRoot = join(root, "apps/web")
  const { createServer, build } = createRequire(join(webRoot, "package.json"))("vite")
  const config = {
    root: webRoot,
    publicDir,
    cacheDir: join(dir, "vite-cache"),
    configFile: join(webRoot, "vite.config.ts"),
    logLevel: "silent",
    resolve: { alias: { "/outside": source } },
  }
  const vite = await createServer({
    ...config,
    server: { port: 0, strictPort: false },
    optimizeDeps: { noDiscovery: true },
  })
  try {
    await vite.listen()
    const port = vite.httpServer.address().port
    for (const target of ["/db.txt", "/images/preview.png", "/preview.png"]) {
      assert.equal((await app.request(target, { headers: { host: "127.0.0.1" } })).status, 404)
      assert.equal((await localRequest(port, target)).status, 404)
    }
    for (const target of [
      "/outside/media/preview.png", "/outside/custom.data", "/@fs" + image,
      "/@fs" + path, "/@fs" + join(aliasDir, "media", "preview.png") + "?raw",
    ]) assert.equal((await localRequest(port, encodeURI(target))).status, 404, target)
  } finally {
    await vite.close()
  }
  await build({ ...config, build: { outDir } })
  assert.equal(readFileSync(join(outDir, "public.txt"), "utf8"), "visible")
  for (const name of ["db.txt", "images", "preview.png"])
    assert.ok(!readdirSync(outDir).includes(name))
  for (const unsafe of [source, media, join(media, "nested"), aliasDir]) {
    await assert.rejects(build({ ...config, build: { outDir: unsafe, emptyOutDir: true } }), /outDir/)
  }
  await assert.rejects(build({
    ...config, build: { outDir, emptyOutDir: true, rollupOptions: { output: { dir: aliasDir } } },
  }), /outDir/)
  assert.equal(readFileSync(image, "utf8"), "secret image")
  assert.ok(readdirSync(source).includes("custom.data"))
  assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 10)
})
