import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import type { TestContext } from "node:test"
import { openDatabase, root, type DB } from "../apps/server/src/db"
import { mediaDirectory } from "../apps/server/src/local"
import { createApp } from "../apps/server/src/routes/app"
import { context } from "../apps/server/src/domain/model"
import { initializeSeed } from "../apps/server/src/db/seed"
export const temp = () => {
  const path = join(root, ".remy-tools")
  mkdirSync(path, { recursive: true })
  return mkdtempSync(join(path, "verify-"))
}
export const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
)

export function brokenMediaHeaders() {
  const invalidDepth = Buffer.from(png)
  invalidDepth[24] = 4
  invalidDepth[25] = 6 // Truecolor with alpha only allows 8 or 16 bits.
  const gifHeader = Buffer.from("47494638396101000100800000", "hex")
  return [
    ["png", png.subarray(0, 33)],
    ["png", png.subarray(0, 45)],
    ["png", invalidDepth],
    ["gif", gifHeader],
    ["gif", Buffer.concat([gifHeader, Buffer.alloc(6)])],
  ] as const
}

export function setup(t: TestContext, options: boolean | { seed?: boolean; dbPath?: string } = false) {
  const { seed, dbPath } = typeof options === "boolean" ? { seed: options } : options
  const db = openDatabase(dbPath ?? ":memory:")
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
  function upload(body: BodyInit, headers: Record<string, string> = {}) {
    const init = {
      method: "POST",
      headers: { host: "127.0.0.1", origin: "http://127.0.0.1", ...headers },
      body,
      duplex: "half",
    }
    return app.request("http://127.0.0.1/api/media", init)
  }
  return { db, c: context(db), app, req, make, upload }
}

export function fileSetup(t: TestContext, name = "workspace.data") {
  const dir = temp()
  const dbPath = join(dir, name)
  const fixture = setup(t, { dbPath })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { ...fixture, dir, dbPath, mediaDir: mediaDirectory(fixture.db.location()!) }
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
