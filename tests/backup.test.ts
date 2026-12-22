import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import fs, {
  cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync,
} from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { basename, dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { it } from "node:test"
import { createBackup } from "../apps/server/src/backup"
import { createApp } from "../apps/server/src/routes/app"
import { MEDIA_MAX_BYTES } from "../packages/shared/src"
import { brokenMediaHeaders, fileSetup, png } from "./support"

it("自定义数据库连同已发布图片整目录恢复，忽略未完成的上传和无关文件", async (t) => {
  const { db, upload, req, dir, mediaDir } = fileSetup(t, "自定义路径/工作台.data")
  const { url } = await (await upload(png)).json()
  const bodyMd = "![](" + url + ")"
  const node = await req("POST", "/nodes", { nodeKind: "note", title: "备份", bodyMd }, 201)
  const outDir = join(dir, "backup")
  const pending = createBackup({ database: db, mediaDir, outDir })
  writeFileSync(join(mediaDir, ".tmp-" + randomUUID()), png)
  writeFileSync(join(mediaDir, "unrelated.png"), png)
  writeFileSync(join(mediaDir, randomUUID() + ".txt"), png)
  const path = await pending
  assert.equal(basename(path), "remy.sqlite")
  assert.match(basename(dirname(path)), /^remy-/)
  assert.deepEqual(readdirSync(outDir), [basename(dirname(path))])
  assert.deepEqual(readdirSync(join(dirname(path), "media")), [url.slice(-36) + ".png"])
  const restored = join(dir, "restore")
  cpSync(dirname(path), restored, { recursive: true })
  const copy = new DatabaseSync(join(restored, "remy.sqlite"))
  try {
    assert.equal(copy.prepare("PRAGMA user_version").get()?.user_version, 8)
    assert.equal(copy.prepare("SELECT body_md FROM nodes WHERE id=?").get(node.id)?.body_md, bodyMd)
    const response = await createApp(copy).request(url, { headers: { host: "127.0.0.1" } })
    assert.equal(response.status, 200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png)
  } finally {
    copy.close()
  }
})

it("没有图片目录时可重复备份且不会创建源目录", async (t) => {
  const { db, dir, mediaDir } = fileSetup(t)
  const outDir = join(dir, "backup")
  const save = () => createBackup({ database: db, mediaDir, outDir })
  const first = await save()
  const second = await save()
  assert.notEqual(first, second)
  assert.equal(readdirSync(outDir).length, 2)
  assert.ok(!existsSync(mediaDir))
  assert.deepEqual(readdirSync(dirname(first)), ["remy.sqlite"])
})

it("损坏、超限、软链接或复制失败时清理半成品且保留先前的完整备份", async (t) => {
  const { db, dir, upload, mediaDir } = fileSetup(t)
  const outDir = join(dir, "backup")
  const save = () => createBackup({ database: db, mediaDir, outDir })
  const { url } = await (await upload(png)).json()
  const good = await save()
  const name = url.slice(-36) + ".png"
  const file = join(mediaDir, name)
  const savedFile = join(dirname(good), "media", name)
  const fail = async () => {
    await assert.rejects(save())
    assert.deepEqual(readdirSync(outDir), [basename(dirname(good))])
    assert.deepEqual(readFileSync(savedFile), png)
  }
  for (const [extension, bytes] of brokenMediaHeaders()) {
    const corrupt = join(mediaDir, randomUUID() + "." + extension)
    writeFileSync(corrupt, bytes)
    await fail()
    rmSync(corrupt)
  }
  writeFileSync(file, "invalid")
  await fail()
  writeFileSync(file, png)
  truncateSync(file, MEDIA_MAX_BYTES + 1)
  await fail()
  rmSync(file)
  symlinkSync(savedFile, file)
  await fail()
  rmSync(mediaDir, { recursive: true })
  symlinkSync(dirname(savedFile), mediaDir)
  await fail()
  rmSync(mediaDir)
  mkdirSync(mediaDir)
  writeFileSync(file, png)
  const write = t.mock.method(fs, "writeFileSync", () => { throw new Error("模拟目标写入失败") })
  syncBuiltinESMExports()
  try {
    await fail()
    assert.equal(write.mock.callCount(), 1)
  } finally {
    write.mock.restore()
    syncBuiltinESMExports()
  }
})
