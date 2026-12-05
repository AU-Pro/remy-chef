import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwind from "@tailwindcss/vite"
import { cpSync, existsSync, realpathSync } from "node:fs"
import { resolve, sep } from "node:path"
import {
  databaseFiles,
  databasePath,
  localAuthority,
  root,
} from "../server/src/local"
import { fileURLToPath } from "node:url"

// pnpm dev starts the API in apps/server. Programmatic callers can start both servers in one cwd.
const privateFiles = new Set([
  ...databaseFiles(databasePath(resolve(root, "apps/server"))),
  ...databaseFiles(databasePath()),
])

function isPrivateFile(path: string) {
  return (
    privateFiles.has(path) ||
    (existsSync(path) && privateFiles.has(realpathSync(path)))
  )
}

let filteredPublicDir: string | undefined
export default defineConfig({
  plugins: [
    {
      name: "remy-local-access",
      // Vite normally copies public files into dist. A copy loses the database's original path.
      config(config, { command }) {
        if (
          command !== "build" ||
          config.publicDir === false ||
          config.build?.copyPublicDir === false
        )
          return
        const publicDir = resolve(
          config.root ?? process.cwd(),
          config.publicDir ?? "public",
        )
        if (
          [...privateFiles].some((path) => path.startsWith(publicDir + sep))
        ) {
          filteredPublicDir = publicDir
          return { build: { copyPublicDir: false } }
        }
      },
      generateBundle({ dir }, _bundle, isWrite) {
        if (
          isWrite &&
          filteredPublicDir &&
          dir &&
          existsSync(filteredPublicDir)
        )
          cpSync(filteredPublicDir, dir, {
            recursive: true,
            dereference: true,
            filter: (path) => !isPrivateFile(path),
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
          if (candidates.some(isPrivateFile)) {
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
        ...privateFiles,
        "**/.remy-data/**",
        "**/*.sqlite*",
        "**/.git/**",
        "**/.env*",
        "**/*.{crt,pem}",
      ],
    },
  },
})
