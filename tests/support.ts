import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync } from "node:fs"
import { join } from "node:path"
import type { TestContext } from "node:test"
import { openDatabase, root, type DB } from "../apps/server/src/db"
import { createApp } from "../apps/server/src/routes/app"
import { context } from "../apps/server/src/domain/model"
import { initializeSeed } from "../apps/server/src/db/seed"
export const temp = () => {
  const path = join(root, ".remy-tools")
  mkdirSync(path, { recursive: true })
  return mkdtempSync(join(path, "verify-"))
}
export function setup(t: TestContext, seed = false) {
  const db = openDatabase(":memory:")
  t.after(() => db.close())
  if (seed) initializeSeed(db)
  const app = createApp(db)
  async function req(
    method: string,
    path: string,
    data?: unknown,
    status = 200,
  ) {
    const res = await app.request("http://127.0.0.1/api" + path, {
      method,
      headers: {
        host: "127.0.0.1",
        origin: "http://127.0.0.1",
        "content-type": "application/json",
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    })
    const v = (await res.json()) as any
    assert.equal(
      res.status,
      status,
      method + " " + path + " " + JSON.stringify(v),
    )
    return v
  }
  const make = (
    nodeKind: string,
    title: string,
    projectId: string | null = null,
  ) => req("POST", "/nodes", { nodeKind, title, projectId }, 201)
  return { db, c: context(db), app, req, make }
}
export function snapshot(db: DB) {
  return Object.fromEntries(
    db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name",
      )
      .all()
      .map(({ name }) => [
        name,
        db.prepare("SELECT * FROM " + name + " ORDER BY rowid").all(),
      ]),
  )
}
