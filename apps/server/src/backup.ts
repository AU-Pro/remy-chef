import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { backup, DatabaseSync } from "node:sqlite"
import { databasePath, root } from "./local"

// Keep exports outside Vite's public tree, even when REMY_DB_PATH is customized.
const database = new DatabaseSync(databasePath(), { readOnly: true })
try {
  const directory = join(root, ".remy-data", "backups")
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const stamp = new Date().toISOString().replaceAll(":", "-")
  const file = join(directory, "remy-" + stamp + ".sqlite")
  await backup(database, file)
  console.log(file)
} finally {
  database.close()
}
