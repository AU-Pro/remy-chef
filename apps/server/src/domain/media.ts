import { randomUUID } from "node:crypto"
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, writeFileSync,
} from "node:fs"
import { mkdir, open, rename, unlink } from "node:fs/promises"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import {
  MEDIA_ID_RE, MEDIA_MAX_BYTES, MEDIA_MIME_BY_EXTENSION as types, mediaUrl, type MediaUpload, type MediaUrl,
} from "@remy/shared"
import type { DB } from "../db"
import { mediaDirectory, realPath } from "../local"
import { Problem } from "./model"

type Extension = keyof typeof types
const extensions = Object.keys(types) as Extension[]
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex")
const pngDepths: Record<number, number[]> = {
  0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16],
}
const headerSize = 41 // PNG signature + IHDR including CRC + next chunk length and type

function jpegSegment(marker: number) {
  // Only markers with a length field can begin a segment (not SOI, EOI or restart).
  return (marker >= 0xc0 && marker <= 0xcf) || (marker >= 0xda && marker <= 0xef) || marker === 0xfe
}

// Only inspect the structural header. Keep these checks identical for uploads,
// existing files and backups, without decoding or expanding the pixels.
function detect(header: Buffer, size: number): Extension | undefined {
  if (size >= 45 && header.subarray(0, 8).equals(pngSignature) &&
      header.readUInt32BE(8) === 13 && header.toString("latin1", 12, 16) === "IHDR" &&
      header.readInt32BE(16) > 0 && header.readInt32BE(20) > 0 &&
      pngDepths[header[25]]?.includes(header[24]) &&
      header[26] === 0 && header[27] === 0 && header[28] <= 1 &&
      45 + header.readUInt32BE(33) <= size && /^[a-zA-Z]{4}$/.test(header.toString("latin1", 37, 41))) return "png"

  if (size >= 30 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    const length = header.readUInt16BE(4)
    const next = 4 + length
    if (!jpegSegment(header[3]) || length < 2 || size < next + 6) return
    // Check the following segment too when it fits in the header window.
    if (next < header.length && header[next] !== 0xff) return
    let marker = next + 1
    while (header[marker] === 0xff) marker++
    if (marker < header.length && !jpegSegment(header[marker])) return
    if (marker + 3 <= header.length) {
      const nextLength = header.readUInt16BE(marker + 1)
      if (nextLength < 2 || marker + 1 + nextLength > size) return
    }
    return "jpg"
  }

  const signature = header.toString("latin1", 0, 6)
  if (size >= 13 && (signature === "GIF87a" || signature === "GIF89a") &&
      header.readUInt16LE(6) && header.readUInt16LE(8)) {
    const packed = header[10]
    const tableBytes = (packed & 0x80) ? 3 * (1 << ((packed & 7) + 1)) : 0
    if (size >= 13 + tableBytes + 1) return "gif"
  }

  if (size >= 25 && header.toString("latin1", 0, 4) === "RIFF" &&
      header.readUInt32LE(4) === size - 8 && header.toString("latin1", 8, 12) === "WEBP") {
    const chunk = header.toString("latin1", 12, 16)
    const length = header.readUInt32LE(16)
    if (20 + length + (length % 2) > size) return
    if (chunk === "VP8X" && length === 10) return "webp"
    if (chunk === "VP8L" && length >= 5 && header[20] === 0x2f) return "webp"
    if (chunk === "VP8 " && length >= 10 && header.readUIntBE(23, 3) === 0x9d012a &&
        (header.readUInt16LE(26) & 0x3fff) && (header.readUInt16LE(28) & 0x3fff)) return "webp"
  }
}

export async function uploadMedia(db: DB, request: Request): Promise<MediaUpload> {
  const location = db.location()
  if (!location) throw new Problem(409, "media_unavailable", "请使用文件数据库保存图片")
  const tooLarge = new Problem(413, "media_too_large", "图片不能超过 8 MiB")
  if (Number(request.headers.get("content-length")) > MEDIA_MAX_BYTES) throw tooLarge

  const chunks: Uint8Array[] = []
  let size = 0
  if (request.body) {
    for await (const chunk of request.body) {
      size += chunk.byteLength
      if (size > MEDIA_MAX_BYTES) throw tooLarge
      chunks.push(chunk)
    }
  }
  const bytes = Buffer.concat(chunks, size)
  const ext = detect(bytes.subarray(0, headerSize), size)
  const mime = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
  if (!ext || (mime && mime !== "application/octet-stream" && mime !== types[ext]))
    throw new Problem(415, "unsupported_media_type", "请上传有效的 PNG、JPEG、GIF 或 WebP 图片")

  const dir = mediaDirectory(location)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (!lstatSync(dir).isDirectory()) throw new Problem(409, "media_unavailable", "图片目录不可用")
  const id = randomUUID()
  const temp = join(dir, ".tmp-" + randomUUID())
  const file = await open(temp, "wx", 0o600)
  try {
    try {
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temp, join(dir, id + "." + ext))
  } catch (error) {
    await unlink(temp)
    throw error
  }
  return { url: mediaUrl(id) }
}

function readBytes(fd: number, size: number) {
  const bytes = Buffer.allocUnsafe(size)
  let offset = 0
  while (offset < size) {
    const count = readSync(fd, bytes, offset, size - offset, offset)
    if (!count) throw new Error("图片文件不完整")
    offset += count
  }
  return bytes
}

type VerifiedFile = { fd: number; path: string; size: number; ext: Extension }

// The consumer runs before close. Never reopen a checked pathname for serving or copying.
function withMedia<T>(
  dir: string, id: string, consume: (file: VerifiedFile) => T, candidates = extensions,
): T | null {
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null
  for (const ext of candidates) {
    const path = join(dir, id + "." + ext)
    const entry = lstatSync(path, { throwIfNoEntry: false })
    if (!entry) continue
    if (!entry.isFile()) return null
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > MEDIA_MAX_BYTES) return null
      const header = readBytes(fd, Math.min(headerSize, stat.size))
      if (detect(header, stat.size) !== ext) return null
      return consume({ fd, path, size: stat.size, ext })
    } finally {
      closeSync(fd)
    }
  }
  return null
}

function lookup<T>(db: DB, id: string, consume: (file: VerifiedFile) => T) {
  const location = db.location()
  if (!location || !MEDIA_ID_RE.test(id)) return null
  try {
    return withMedia(mediaDirectory(location), id, consume)
  } catch {
    // A removed or unreadable file is unavailable. Backup propagates I/O errors.
    return null
  }
}

export function resolveMedia(db: DB, url: MediaUrl) {
  return lookup(db, url.slice("/api/media/".length), ({ path }) => path)
}

export function readMedia(db: DB, id: string) {
  return lookup(db, id, ({ fd, size, ext }) => ({ bytes: readBytes(fd, size), mime: types[ext] }))
}

export function copyPublishedMedia(dir: string, name: string, destination: string) {
  const [id, suffix, ...extra] = name.split(".")
  const ext = extensions.find((item) => item === suffix)
  if (!ext || extra.length || !MEDIA_ID_RE.test(id)) return
  const copied = withMedia(dir, id, ({ fd, size }) => {
    writeFileSync(join(destination, name), readBytes(fd, size), { flag: "wx", mode: 0o600 })
    return true
  }, [ext])
  if (!copied) throw new Error("无法备份损坏或不可用的图片 " + name)
}

// Match full filenames independent of whether the original file still exists.
// Compile both directory spellings once for a whole report or transcript.
export function pathRedactor(mediaDir: string) {
  const dirs = new Set([resolve(mediaDir), realPath(mediaDir)])
  const prefixes = new Set([...dirs].flatMap((dir) => [dir, "file://" + dir, pathToFileURL(dir).href]))
  const escaped = [...prefixes].map((prefix) => prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  const file = new RegExp(
    "(?<![\\w./-])(?:" + escaped.join("|") + ")/([0-9a-f-]{36})\\.(?:" + extensions.join("|") + ")(?![\\w/-]|\\.\\w)",
    "g",
  )
  return (text: string) => text.replace(file, (match, id) => MEDIA_ID_RE.test(id) ? mediaUrl(id) : match)
}

export function redactMediaPaths(text: string, mediaDir: string) {
  return pathRedactor(mediaDir)(text)
}

export function redactMediaPathsInValue<T>(value: T, mediaDir: string): T {
  const redact = pathRedactor(mediaDir)
  function visit(item: unknown): unknown {
    if (typeof item === "string") return redact(item)
    if (Array.isArray(item)) return item.map(visit)
    if (item && typeof item === "object")
      return Object.fromEntries(Object.entries(item).map(([key, child]) => [redact(key), visit(child)]))
    return item
  }
  return visit(value) as T
}
