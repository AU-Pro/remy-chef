import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import fsSync, { existsSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs"
import fs from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { join } from "node:path"
import { it } from "node:test"
import {
  extractMediaImages, MEDIA_ACCEPT, MEDIA_MAX_BYTES, MediaId, MediaUpload, MediaUrl, mediaUrl,
} from "../packages/shared/src"
import { readMedia, redactMediaPaths, resolveMedia } from "../apps/server/src/domain/media"
import { listen } from "../apps/server/src/routes/listen"
import { brokenMediaHeaders, fileSetup, png, setup } from "./support"

const id = "b4fbef13-6e37-4d30-9b6f-7a69ce442ad8"
const url = mediaUrl(id)
const token = "![](" + url + ")"

it("图片契约只接受小写 UUID v4 和无后缀的本站 URL", () => {
  assert.equal(MEDIA_ACCEPT, "image/png,image/jpeg,image/gif,image/webp")
  for (const invalid of [id.toUpperCase(), id.replace("-4", "-1"), id.replace("-9", "-7"), id + "\n", "../" + id]) {
    assert.equal(MediaId.safeParse(invalid).success, false)
    assert.throws(() => mediaUrl(invalid))
  }
  for (const invalid of [url + "?a", url + "#b", url + ".png", url + "/", "https://x" + url, url + " "])
    assert.equal(MediaUrl.safeParse(invalid).success, false)
  assert.equal(MediaUpload.safeParse({ url, path: "/private" }).success, false)
})

it("内联、转义、标题、尖括号和前后引用保留重复项及 UTF-16 原文位置", () => {
  const other = mediaUrl(randomUUID())
  const tokens = [
    "![含\\[方\\]括号和\\\\](" + url + ' "标题")',
    "![图](<" + other + "> '图注')",
    "![图][ReF]", "![ref][]", "![REF]", token, token,
  ]
  const prefix = "[previous]: " + url + "\r\n\r\n汉字🥘 "
  const md = prefix + tokens.join(" 🧑‍🍳 ") + "\r\n\r\n[ref]: <" + other + '> "引用"\r\n'
  const images = extractMediaImages(md)
  assert.deepEqual(images.map((image) => image.url), [url, other, other, other, other, url, url])
  assert.deepEqual(images.map(({ start, end }) => md.slice(start, end)), tokens)
  assert.equal(images[0].start, prefix.length)
  assert.equal(extractMediaImages("[x]: " + url + "\n![x]")[0].url, url)
})

it("列表中的图片按原文位置提取，列表代码和多行注释中的定义不生效", () => {
  const before = "- 列表 🥘\r\n\r\n    "
  const after = "\n\n      " + token + "\n\n<!--\n[ref]: " + url + "\n" + token + "\n-->\n![ref]"
  assert.deepEqual(extractMediaImages(before + token + after), [
    { url, start: before.length, end: before.length + token.length },
  ])
})

it("跳过代码、普通链接、HTML、转义感叹号、错误地址及代码内定义", () => {
  const md = [
    "```md", token, "[sample]: " + url, "```", "~~~", token, "~~~~",
    "    " + token, "\t" + token, "  \t" + token, "`" + token + "`",
    "```" + token + "```", "", "``跨行\n` " + token + " ``", "\\" + token, "[普通](" + url + ")", url,
    '<img src="' + url + '">', "![x](https://external.test" + url + ")",
    "![x](" + url + "#f)", "![x](" + url + "?x)", "![x](" + url + ".png)",
    "![sample]", "![x][no]", "[no]: https://external.test" + url, token,
  ].join("\n")
  assert.deepEqual(extractMediaImages(md), [{ url, start: md.lastIndexOf(token), end: md.length }])
})

const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64")
const jpg = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAJgABAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k=",
  "base64",
)
const webp = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64")

it("四种图片按文件头保存并原样返回，目录按需创建，GET 只允许规范 ID", async (t) => {
  const { app, upload, req, mediaDir } = fileSetup(t)
  const get = (path: string) => app.request(path, { headers: { host: "127.0.0.1" } })
  assert.equal((await get(url)).status, 404)
  assert.ok(!existsSync(mediaDir))
  for (const [mime, bytes, ext] of [
    ["image/png", png, "png"], ["image/gif", gif, "gif"],
    ["image/jpeg", jpg, "jpg"], ["image/webp", webp, "webp"],
  ] as const) {
    const post = await upload(bytes, { "content-type": mime })
    assert.equal(post.status, 201, mime)
    const { url } = MediaUpload.parse(await post.json())
    const result = await get(url)
    assert.equal(result.status, 200)
    assert.equal(result.headers.get("content-type"), mime)
    assert.equal(result.headers.get("x-content-type-options"), "nosniff")
    assert.equal(result.headers.get("cache-control"), "private, max-age=31536000, immutable")
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes)
    assert.ok(existsSync(join(mediaDir, url.slice(-36) + "." + ext)))
    for (const path of [url + "." + ext, url + "/x", url + "?suffix", "/api/media/" + url.slice(-36).toUpperCase(),
      "/api/media/..%2f" + url.slice(-36), "/api/media/%252e%252e%252f" + url.slice(-36)]) {
      assert.equal((await req("GET", path.slice(4), undefined, 404)).error.code, "not_found")
    }
  }
  assert.equal(readdirSync(mediaDir).length, 4)
})

it("上传和读取均拒绝不完整的块、非法像素格式和缺失的全局颜色表", async (t) => {
  const { db, req, upload, mediaDir } = fileSetup(t)
  mkdirSync(mediaDir)
  const badMarker = Buffer.from(jpg)
  badMarker[20] = 0
  for (const [ext, bytes] of [
    ...brokenMediaHeaders(), ["jpg", jpg.subarray(0, 32)], ["jpg", badMarker], ["webp", webp.subarray(0, -1)],
  ] as const) {
    assert.equal((await upload(bytes)).status, 415, ext + " " + bytes.length)
    const file = join(mediaDir, id + "." + ext)
    writeFileSync(file, bytes)
    assert.equal(resolveMedia(db, url), null)
    assert.equal((await req("GET", "/media/" + id, undefined, 404)).error.code, "not_found")
    rmSync(file)
  }
})

it("拒绝空文件、SVG、HTML、伪造类型及截断的头，不发布临时文件", async (t) => {
  const { upload, mediaDir } = fileSetup(t)
  const zeroWidth = Buffer.from(png)
  zeroWidth.writeUInt32BE(0, 16)
  const brokenChunk = Buffer.from(webp)
  brokenChunk.writeUInt32LE(100, 16)
  for (const bytes of [
    Buffer.alloc(0), Buffer.from("<svg/>"), Buffer.from("<!DOCTYPE html>"),
    png.subarray(0, 8), png.subarray(0, 29), zeroWidth,
    jpg.subarray(0, 3), jpg.subarray(0, 12), jpg.subarray(0, 21), Buffer.from("ffd8ffd9".repeat(5), "hex"),
    gif.subarray(0, 12), Buffer.concat([gif.subarray(0, 6), Buffer.alloc(7)]),
    webp.subarray(0, 12), webp.subarray(0, 20), brokenChunk,
  ]) {
    const result = await upload(bytes)
    assert.equal(result.status, 415)
    assert.equal((await result.json()).error.code, "unsupported_media_type")
  }
  assert.equal((await upload(png, { "content-type": "image/jpeg" })).status, 415)
  assert.ok(!existsSync(mediaDir))
})

it("严格执行 8 MiB 限制，包括无长度或低报长度的分块流，超限立即终止", async (t) => {
  const { upload, mediaDir } = fileSetup(t)
  const exact = Buffer.alloc(MEDIA_MAX_BYTES)
  png.copy(exact)
  assert.equal((await upload(exact, { "content-length": String(exact.length) })).status, 201)
  assert.equal((await upload(png, { "content-length": String(exact.length + 1) })).status, 413)
  const lengths: Record<string, string>[] = [{}, { "content-length": "1" }]
  for (const headers of lengths) {
    let cancelled = false
    let count = 0
    const stream = new ReadableStream({
      pull(controller) {
        controller.enqueue(count++ === 0 ? exact : Buffer.alloc(1))
      },
      cancel() { cancelled = true },
    })
    const result = await upload(stream, headers)
    assert.equal(result.status, 413)
    assert.equal((await result.json()).error.code, "media_too_large")
    assert.ok(cancelled)
    assert.ok(count <= 3)
  }
  assert.equal(readdirSync(mediaDir).length, 1)
})

it("内存库不可上传，Host 和 Origin 在读取图片前校验", async (t) => {
  const { upload, app } = setup(t)
  const result = await upload(png)
  assert.equal(result.status, 409)
  assert.equal((await result.json()).error.code, "media_unavailable")
  const invalid: Record<string, string>[] = [{ host: "evil.test" }, { origin: "https://evil.test" }, { origin: "" }]
  for (const headers of invalid) {
    const denied = await upload(png, headers)
    assert.equal(denied.status, 403)
    assert.equal((await denied.json()).error.code, "forbidden")
  }
  assert.equal((await app.request(url, { headers: { host: "evil.test" } })).status, 403)
})

it("下载和预览均拒绝软链接、FIFO、超限、损坏及错扩展名的文件", async (t) => {
  const { db, req, upload, dir, mediaDir } = fileSetup(t)
  const other = join(dir, "other")
  const name = id + ".png"
  const file = join(mediaDir, name)
  const invalid = async () => {
    assert.equal(resolveMedia(db, url), null)
    assert.equal(readMedia(db, id), null)
    const error = (await req("GET", "/media/" + id, undefined, 404)).error
    assert.equal(error.code, "not_found")
    assert.ok(!JSON.stringify(error).includes(dir))
  }
  mkdirSync(mediaDir)
  writeFileSync(file, png)
  assert.equal(resolveMedia(db, url), file)
  renameSync(mediaDir, other)
  symlinkSync(other, mediaDir)
  await invalid()
  assert.equal((await upload(png)).status, 409)
  assert.deepEqual(readdirSync(other), [name])
  rmSync(mediaDir)
  mkdirSync(mediaDir)
  symlinkSync(join(other, name), file)
  await invalid()
  rmSync(file)
  execFileSync("mkfifo", [file])
  await invalid()
  rmSync(file)
  writeFileSync(file, gif)
  await invalid()
  writeFileSync(file, Buffer.from("not png"))
  await invalid()
  writeFileSync(file, png)
  truncateSync(file, MEDIA_MAX_BYTES + 1)
  await invalid()
})

it("脱敏同时匹配含元字符的原目录和实际目录，保留其他路径", (t) => {
  const { dir, mediaDir } = fileSetup(t, "中文 [资料] $(1)+/test.db")
  mkdirSync(mediaDir)
  const alias = join(dir, "图片 [链接] (2)+")
  symlinkSync(mediaDir, alias)
  const a = join(alias, id + ".png")
  const b = join(mediaDir, id + ".jpg")
  assert.equal(redactMediaPaths(a + " 和 " + b + "。", alias), url + " 和 " + url + "。")
  assert.equal(redactMediaPaths(a + ".bak " + b + "x", alias), a + ".bak " + b + "x")
  assert.equal(redactMediaPaths("/other" + a, alias), "/other" + a)
})

it("原子发布失败时删掉临时文件，返回统一错误且不泄露保存路径", async (t) => {
  const { upload, mediaDir } = fileSetup(t)
  const rename = t.mock.method(fs, "rename", () => { throw new Error("模拟发布失败") })
  const log = t.mock.method(console, "error", () => {})
  syncBuiltinESMExports()
  try {
    const response = await upload(png)
    assert.equal(response.status, 500)
    const body = await response.json()
    assert.equal(body.error.code, "internal_error")
    assert.ok(!JSON.stringify(body).includes(mediaDir))
    assert.deepEqual(readdirSync(mediaDir), [])
    assert.equal(rename.mock.callCount(), 1)
    assert.equal(log.mock.callCount(), 1)
  } finally {
    rename.mock.restore()
    syncBuiltinESMExports()
  }
})

it("真实 HTTP 分块上传无需 Content-Length，超出一字节也返回 JSON 错误", async (t) => {
  const { db, mediaDir } = fileSetup(t)
  const server = listen(db, 0)
  await once(server, "listening")
  try {
    const address = server.address()
    assert.ok(address && typeof address !== "string")
    const origin = "http://127.0.0.1:" + address.port
    const post = (chunks: Uint8Array[]) => {
      const init = {
        method: "POST", headers: { origin }, duplex: "half",
        body: new ReadableStream({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(chunk)
            controller.close()
          },
        }),
      }
      return fetch(origin + "/api/media", init)
    }
    assert.equal((await post([png.subarray(0, 5), png.subarray(5)])).status, 201)
    const result = await post([png, Buffer.alloc(MEDIA_MAX_BYTES - png.byteLength), Buffer.alloc(1)])
    assert.equal(result.status, 413)
    assert.equal((await result.json()).error.code, "media_too_large")
    assert.equal(readdirSync(mediaDir).length, 1)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

it("预览只读文件头，下载沿用同一文件描述符读取原文件", async (t) => {
  const { db, upload, mediaDir } = fileSetup(t)
  const { url } = await (await upload(png)).json()
  const id = url.slice(-36)
  const file = join(mediaDir, id + ".png")
  truncateSync(file, MEDIA_MAX_BYTES)
  const read = fsSync.readSync
  let replaceAfterHeader = false
  const calls = t.mock.method(fsSync, "readSync", (
    fd: number, bytes: Buffer, offset: number, length: number, position: number,
  ) => {
    const size = read(fd, bytes, offset, length, position)
    if (replaceAfterHeader) {
      replaceAfterHeader = false
      renameSync(file, file + ".original")
      writeFileSync(file, gif)
    }
    return size
  })
  syncBuiltinESMExports()
  try {
    assert.equal(resolveMedia(db, url), file)
    assert.equal(calls.mock.callCount(), 1)
    assert.ok(Number(calls.mock.calls[0].arguments[3]) <= 64)
    replaceAfterHeader = true
    const result = readMedia(db, id)
    assert.equal(result?.bytes.length, MEDIA_MAX_BYTES)
    assert.deepEqual(result?.bytes.subarray(0, png.length), png)
    assert.equal(resolveMedia(db, url), null)
  } finally {
    calls.mock.restore()
    syncBuiltinESMExports()
  }
})
