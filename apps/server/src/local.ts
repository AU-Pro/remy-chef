import { existsSync, realpathSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

let root = dirname(fileURLToPath(import.meta.url))
while (!(
  existsSync(join(root, "pnpm-workspace.yaml")) &&
  existsSync(join(root, "package.json"))
)) {
  if (dirname(root) === root) throw new Error("找不到 Remy 工作区")
  root = dirname(root)
}
export { root }

export function databasePath(cwd = process.cwd()) {
  const path = process.env.REMY_DB_PATH || join(root, ".remy-data/remy.sqlite")
  return path === ":memory:" ? path : resolve(cwd, path)
}

export function databaseFiles(path: string | null) {
  if (!path || path === ":memory:") return new Set<string>()
  const base = existsSync(path) ? realpathSync(path) : resolve(path)
  return new Set(
    ["", "-wal", "-shm", "-journal"].map((suffix) => base + suffix),
  )
}

export function localAuthority(host: string) {
  const m = /^(127\.0\.0\.1|localhost)(?::([0-9]{1,5}))?$/.exec(host)
  return !!m && (!m[2] || (Number(m[2]) > 0 && Number(m[2]) <= 65535))
}
