import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { mkdirSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { databasePath } from "../local"
export { root } from "../local"

export type DB = DatabaseSync
export type Value = SQLInputValue
export const now = () => new Date().toISOString()
export function withTransaction<T>(
  db: DB,
  fn: () => T extends PromiseLike<unknown> ? never : T,
): T {
  if (db.isTransaction) throw new Error("禁止嵌套事务")
  db.exec("BEGIN IMMEDIATE")
  try {
    const result = fn()
    if (result && typeof (result as { then?: unknown }).then === "function")
      throw new Error("事务回调必须同步")
    db.exec("COMMIT")
    return result
  } catch (error) {
    db.exec("ROLLBACK")
    throw error
  }
}

const latestVersion = 11
function databaseVersion(db: DB) {
  const version = db.prepare("PRAGMA user_version").get()!.user_version
  if (typeof version !== "number" || version < 0 || version > latestVersion)
    throw new Error("不支持此数据库版本")
  return version
}

function setForeignKeys(db: DB, enabled: boolean) {
  db.exec(enabled ? "PRAGMA foreign_keys=ON" : "PRAGMA foreign_keys=OFF")
  if (db.prepare("PRAGMA foreign_keys").get()!.foreign_keys !== Number(enabled))
    throw new Error("数据库外键开关设置失败")
}

function migrate(db: DB) {
  // Another connection may have upgraded the file before BEGIN IMMEDIATE.
  const version = databaseVersion(db)
  if (version === latestVersion) return
  for (let next = version + 1; next <= 8; next++)
    db.exec(readFileSync(new URL(`./00${next}.sql`, import.meta.url), "utf8"))

  if (version < 9) migratePriorities(db)
  if (version < 10) db.exec(readFileSync(new URL("./010.sql", import.meta.url), "utf8"))
  if (version < 11) db.exec(readFileSync(new URL("./011.sql", import.meta.url), "utf8"))
  if (db.prepare("PRAGMA foreign_key_check").all().length)
    throw new Error("迁移后外键检查失败")
}

function migratePriorities(db: DB) {
  const counts = () => db.prepare(`
    SELECT (SELECT COUNT(*) FROM nodes) AS nodes,
           (SELECT COUNT(node_id) FROM activity_events) AS linked_events
  `).get()!
  const before = counts()
  db.exec(readFileSync(new URL("./009.sql", import.meta.url), "utf8"))
  const after = counts()
  if (before.nodes !== after.nodes) throw new Error("迁移后节点数量不一致")
  if (before.linked_events !== after.linked_events) throw new Error("迁移后活动关联数量不一致")
  const schema = db.prepare(`
    SELECT COUNT(*) AS objects FROM sqlite_schema
    WHERE (type='index' AND tbl_name='nodes'
      AND name IN ('project_board','global_board','active_project','frame_members'))
       OR (type='trigger' AND tbl_name='board_columns'
      AND name IN ('validate_bindings_0','validate_bindings_1'))
  `).get()!
  if (schema.objects !== 6) throw new Error("迁移后缺少节点索引或泳道触发器")
}

export function openDatabase(path = databasePath()) {
  if (path !== ":memory:")
    mkdirSync(dirname(resolve(path)), { recursive: true })
  const db = new DatabaseSync(path)
  try {
    db.exec("PRAGMA busy_timeout=5000")
    setForeignKeys(db, true)
    if (path !== ":memory:") db.exec("PRAGMA journal_mode=WAL")
    if (databaseVersion(db) < latestVersion) {
      // DROP TABLE would otherwise clear activity_events.node_id via ON DELETE SET NULL.
      try {
        setForeignKeys(db, false)
        withTransaction(db, () => migrate(db))
      } finally {
        setForeignKeys(db, true)
      }
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
export function rows<T>(db: DB, sql: string, ...values: Value[]): T[] {
  return db
    .prepare(sql)
    .all(...values)
    .map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
          value,
        ]),
      ),
    ) as T[]
}
export function run(db: DB, sql: string, ...values: Value[]) {
  return db.prepare(sql).run(...values)
}
export function patch(
  db: DB,
  table: string,
  id: string,
  fields: Record<string, Value | undefined>,
) {
  const items = Object.entries(fields).filter(
    (entry): entry is [string, Value] => entry[1] !== undefined,
  )
  if (items.length)
    run(
      db,
      "UPDATE " +
        table +
        " SET " +
        items.map(([key]) => key + "=?").join(",") +
        " WHERE id=?",
      ...items.map(([, value]) => value),
      id,
    )
}
