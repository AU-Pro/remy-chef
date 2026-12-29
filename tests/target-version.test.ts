import { describe, it, beforeEach } from "node:test"
import assert from "node:assert/strict"
import {
  flushVersion,
  versionEdits,
  versionKey,
} from "../apps/web/src/features/inspector/target-version"

const store = new Map<string, string>()
const localStorageMock = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, value) },
  removeItem: (key: string) => { store.delete(key) },
}

describe("演进版本草稿协调", () => {
  beforeEach(() => {
    store.clear()
    versionEdits.clear()
    Object.defineProperty(globalThis, "localStorage", { value: localStorageMock, configurable: true })
  })

  it("延迟返回的旧草稿 A 不会覆盖新输入的 B", async () => {
    const id = "node-race"
    localStorage.setItem(versionKey(id), "A")
    let release!: (value: unknown) => void
    const delayed = new Promise((resolve) => { release = resolve })
    const writes: string[] = []
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method || init.method === "GET") {
        await delayed
        return Response.json({ node: { id, targetVersion: "server" } })
      }
      const body = JSON.parse(String(init.body))
      writes.push(body.targetVersion)
      return Response.json({ id, targetVersion: body.targetVersion })
    }) as typeof fetch

    const recovering = flushVersion(id)
    versionEdits.set(id, { value: "B", saved: "server" })
    localStorage.setItem(versionKey(id), "B")
    release({})
    await recovering
    assert.deepEqual(writes, ["B"])
    assert.equal(localStorage.getItem(versionKey(id)), null)
  })

  it("保存期间再次编辑只补发最新值，重复保存不会重复提交", async () => {
    const id = "node-edit"
    const writes: string[] = []
    let finish!: () => void
    const firstWrite = new Promise<void>((resolve) => { finish = resolve })
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { targetVersion } = JSON.parse(String(init?.body))
      writes.push(targetVersion)
      if (writes.length === 1) await firstWrite
      return Response.json({ id, targetVersion })
    }) as typeof fetch

    const edit = { value: "B", saved: "A" }
    versionEdits.set(id, edit)
    const saving = flushVersion(id)
    edit.value = "C"
    localStorage.setItem(versionKey(id), "C")
    const repeated = flushVersion(id)
    assert.deepEqual(writes, ["B"])
    finish()
    await Promise.all([saving, repeated])
    assert.deepEqual(writes, ["B", "C"])
    assert.equal(versionEdits.has(id), false)
    assert.equal(localStorage.getItem(versionKey(id)), null)
  })
})
