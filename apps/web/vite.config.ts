import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwind from "@tailwindcss/vite"
import { cpSync, existsSync } from "node:fs"
import { isAbsolute, resolve } from "node:path"
import { databasePath, localAuthority, privateFiles } from "../server/src/local"
import { fileURLToPath } from "node:url"

const webRoot = fileURLToPath(new URL(".", import.meta.url))
const privatePaths = privateFiles(databasePath(webRoot))
let copyPublic = false
export default defineConfig({
  plugins: [
    {
      name: "remy-local-access",
      enforce: "pre",
      config(config, { command }) {
        // A symlink anywhere in public/ can target private data outside it.
        copyPublic = command === "build" && config.build?.copyPublicDir !== false
        if (copyPublic) return { build: { copyPublicDir: false } }
      },
      buildStart() {
        // Vite empties these directories at renderStart, before generateBundle.
        const { root, build, command } = this.environment.config
        if (command !== "build") return
        const output = build.rollupOptions.output
        const dirs = [build.outDir]
        for (const option of Array.isArray(output) ? output : [output]) {
          if (option?.dir) dirs.push(option.dir)
        }
        if (dirs.some((dir) => privatePaths.overlaps(resolve(root, dir))))
          throw new Error("Vite outDir 与 Remy 数据库或图片目录重叠，已停止构建")
      },
      load(id) {
        const path = id.split("?")[0]
        if (isAbsolute(path) && privatePaths.has(path))
          throw new Error("禁止导入 Remy 私有文件")
      },
      generateBundle({ dir }, _bundle, isWrite) {
        const { publicDir } = this.environment.config
        if (isWrite && copyPublic && dir && publicDir && existsSync(publicDir))
          cpSync(publicDir, dir, {
            recursive: true,
            dereference: true,
            filter: (path) => !privatePaths.has(path),
          })
      },
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (!localAuthority(req.headers.host ?? "")) {
            res.writeHead(403).end()
            return
          }
          let pathname: string
          try {
            pathname = decodeURIComponent(
              new URL(req.url ?? "/", "http://localhost").pathname,
            )
          } catch {
            res.writeHead(404).end()
            return
          }
          const candidates = pathname.startsWith("/@fs/")
            ? [pathname.slice(4)]
            : [server.config.publicDir, server.config.root]
                .filter(Boolean)
                .map((dir) => resolve(dir, "." + pathname))
          for (const { find, replacement } of server.config.resolve.alias) {
            if (typeof find === "string" ? pathname.startsWith(find) : find.test(pathname)) {
              const mapped = pathname.replace(find, replacement)
              candidates.push(resolve(server.config.root, mapped), resolve(server.config.root, "." + mapped))
              break
            }
          }
          if (candidates.some(privatePaths.has)) {
            res.writeHead(404).end()
            return
          }
          next()
        })
      },
    },
    react(),
    tailwind(),
  ],
  build: {
    rollupOptions: {
      output: { manualChunks: { react: ["react", "react-dom/client"] } },
    },
  },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:" + (process.env.REMY_PORT || 4310),
        changeOrigin: false,
      },
    },
    fs: {
      deny: [
        ...privatePaths.deny,
        "**/.remy-data/**",
        "**/*.sqlite*",
        "**/.git/**",
        "**/.env*",
        "**/*.{crt,pem}",
      ],
    },
  },
})
