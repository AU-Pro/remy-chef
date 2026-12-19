import { existsSync, realpathSync } from "node:fs"
import { basename, dirname, join, resolve, sep } from "node:path"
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

const defaultDatabase = join(root, ".remy-data/remy.sqlite")

export function databasePath(cwd = process.cwd()) {
  const path = process.env.REMY_DB_PATH || defaultDatabase
  return path === ":memory:" ? path : resolve(cwd, path)
}

export function mediaDirectory(dbLocation: string) {
  return join(dirname(dbLocation), "media")
}

// Resolve the existing parent even before the first upload/build creates the leaf.
export function realPath(path: string): string {
  const absolute = resolve(path)
  if (existsSync(absolute)) return realpathSync.native(absolute)
  return join(realPath(dirname(absolute)), basename(absolute))
}

function variants(path: string) {
  return new Set([resolve(path), realPath(path)])
}

export function privateFiles(location?: string | null) {
  // The CLI, dev server and Vite can inherit the same relative setting from
  // different working directories. Protect each possible file and its media.
  const databases = new Set([
    defaultDatabase, databasePath(root), databasePath(), databasePath(join(root, "apps/server")), location,
  ])
  const files = new Set<string>()
  const directories = new Set(variants(dirname(defaultDatabase)))
  for (const db of databases) {
    if (!db || db === ":memory:") continue
    for (const base of variants(db)) {
      for (const suffix of ["", "-wal", "-shm", "-journal"])
        for (const file of variants(base + suffix)) files.add(file)
      for (const dir of variants(mediaDirectory(base))) directories.add(dir)
    }
  }

  function contains(dir: string, path: string) {
    return path === dir || path.startsWith(join(dir, sep))
  }
  function has(path: string) {
    for (const candidate of variants(path)) {
      if (files.has(candidate)) return true
      for (const dir of directories) if (contains(dir, candidate)) return true
    }
    return false
  }
  return {
    has,
    deny: [...files, ...Array.from(directories, (dir) => dir + "/**")],
    overlaps(path: string) {
      if (has(path)) return true
      for (const output of variants(path))
        for (const source of [...files, ...directories])
          if (contains(output, source)) return true
      return false
    },
  }
}

export function localAuthority(host: string) {
  const m = /^(127\.0\.0\.1|localhost)(?::([0-9]{1,5}))?$/.exec(host)
  return !!m && (!m[2] || (Number(m[2]) > 0 && Number(m[2]) <= 65535))
}
