import { randomUUID } from "node:crypto"
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs"
import { join } from "node:path"
import { backup, DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import { copyPublishedMedia } from "./domain/media"
import { databasePath, mediaDirectory, root } from "./local"

export async function createBackup({ database, mediaDir, outDir }: {
  database: DatabaseSync
  mediaDir: string
  outDir: string
}) {
  mkdirSync(outDir, { recursive: true, mode: 0o700 })
  const stamp = new Date().toISOString().replaceAll(":", "-") + "-" + randomUUID()
  const final = join(outDir, "remy-" + stamp)
  const staging = final + ".partial"
  mkdirSync(staging, { mode: 0o700 })
  try {
    await backup(database, join(staging, "remy.sqlite"))
    const directory = lstatSync(mediaDir, { throwIfNoEntry: false })
    if (directory) {
      if (!directory.isDirectory()) throw new Error("无法备份图片目录")
      const destination = join(staging, "media")
      mkdirSync(destination, { mode: 0o700 })
      for (const entry of readdirSync(mediaDir, { withFileTypes: true })) {
        if (entry.name.startsWith(".tmp-")) continue
        if (entry.isSymbolicLink()) throw new Error("图片目录包含软链接，备份已取消")
        copyPublishedMedia(mediaDir, entry.name, destination)
      }
    }
    renameSync(staging, final)
    return join(final, "remy.sqlite")
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    throw error
  }
}

async function main() {
  const database = new DatabaseSync(databasePath(), { readOnly: true })
  try {
    console.log(await createBackup({
      database,
      mediaDir: mediaDirectory(database.location()!),
      outDir: join(root, ".remy-data", "backups"),
    }))
  } finally {
    database.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main()
