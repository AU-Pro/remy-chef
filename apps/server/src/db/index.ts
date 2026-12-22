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
export function openDatabase(path = databasePath()) {
  if (path !== ":memory:")
    mkdirSync(dirname(resolve(path)), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000")
  if (path !== ":memory:") db.exec("PRAGMA journal_mode=WAL")
  try {
    withTransaction(db, () => {
      const version = db.prepare("PRAGMA user_version").get()!.user_version
      if (typeof version !== "number" || version < 0 || version > 8)
        throw new Error("不支持此数据库版本")
      if (version === 0)
        db.exec(readFileSync(new URL("./001.sql", import.meta.url), "utf8"))
      if (version < 2)
        db.exec(readFileSync(new URL("./002.sql", import.meta.url), "utf8"))
      if (version < 3)
        db.exec(readFileSync(new URL("./003.sql", import.meta.url), "utf8"))
      if (version < 4)
        db.exec(readFileSync(new URL("./004.sql", import.meta.url), "utf8"))
      if (version < 5)
        db.exec(readFileSync(new URL("./005.sql", import.meta.url), "utf8"))
      if (version < 6)
        db.exec(readFileSync(new URL("./006.sql", import.meta.url), "utf8"))
      if (version < 7)
        db.exec(readFileSync(new URL("./007.sql", import.meta.url), "utf8"))
      if (version < 8)
        db.exec(readFileSync(new URL("./008.sql", import.meta.url), "utf8"))
    })
  } catch (error) {
    db.close()
    throw error
  }
  return db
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
