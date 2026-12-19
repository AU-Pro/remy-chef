import { z } from "zod"

export const MEDIA_MAX_BYTES = 8 * 1024 * 1024
export const MEDIA_MIME_BY_EXTENSION = {
  png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp",
} as const
export const MEDIA_MIME_TYPES = Object.values(MEDIA_MIME_BY_EXTENSION)
export const MEDIA_ACCEPT = MEDIA_MIME_TYPES.join(",")
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
export const MEDIA_ID_RE = new RegExp("^" + uuid + "$")
export const MediaId = z.string().regex(MEDIA_ID_RE)
export type MediaId = z.infer<typeof MediaId>
export const MediaUrl = z.string().regex(new RegExp("^/api/media/" + uuid + "$"))
export type MediaUrl = z.infer<typeof MediaUrl>
export const MediaUpload = z.strictObject({ url: MediaUrl })
export type MediaUpload = z.infer<typeof MediaUpload>

export function mediaUrl(id: string): MediaUrl {
  return "/api/media/" + MediaId.parse(id)
}

// UTF-16 offsets into the original Markdown, including the complete image token.
export type MediaOccurrence = { url: MediaUrl; start: number; end: number }

function label(text: string) {
  return text.trim().replace(/\s+/g, " ").toLowerCase()
}

const definition = /^ {0,3}\[((?:\\.|[^\\\[\]])+)\]:[ \t]*(?:<([^<>\s]+)>|(\S+))(?:[ \t]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^)\\])*\)))?[ \t]*$/

type Span = { start: number; end: number }
type Definition = Span & { url: string; image: boolean; link: boolean }

function scanMarkdownImages(md: string) {
  const definitions = new Map<string, Definition>()
  const images: (Span & { url: string })[] = []
  if (!md.includes("![")) return { images, definitions }
  const paragraphs: Span[] = []
  const listIndents: number[] = []
  let fence: string | undefined
  let comment = false
  // Normalize indentation only for block classification. Positions below always
  // refer to the original Markdown, including tabs and CRLFs.
  for (const line of md.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    const text = line[0].replace(/[\r\n]+$/, "")
    if (comment) {
      if (text.includes("-->")) comment = false
      continue
    }
    if (!text.trim()) continue
    const leading = /^[ \t]*/.exec(text)![0]
    let indent = 0
    for (const char of leading) indent += char === "\t" ? 4 - indent % 4 : 1
    while (listIndents.length && indent < listIndents.at(-1)!) listIndents.pop()
    const base = listIndents.at(-1) ?? 0
    let block = " ".repeat(indent - base) + text.slice(leading.length)
    if (fence) {
      const close = /^ {0,3}(`+|~+)[ \t]*$/.exec(block)
      if (close?.[1].startsWith(fence)) fence = undefined
      continue
    }
    const item = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?: {1,4}(?! )|[ \t]|$)/.exec(block)
    if (item) {
      listIndents.push(base + item[0].length)
      block = block.slice(item[0].length)
    }
    const previous = paragraphs.at(-1)
    const continuation = !item && previous?.end === line.index
    // Four extra columns start code only at a block boundary, relative to
    // the current list item. A code block cannot interrupt a paragraph.
    if (!continuation && /^(?: {4}| {0,3}\t)/.test(block)) continue
    if (/^ {0,3}<!--/.test(block)) {
      comment = !block.includes("-->")
      continue
    }
    fence = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(block)?.[1]
    if (fence) continue
    const end = line.index + line[0].length
    const ref = !continuation && definition.exec(block)
    if (ref) {
      const key = label(ref[1])
      if (!definitions.has(key)) definitions.set(key, {
        url: ref[2] ?? ref[3], start: line.index, end, image: false, link: false,
      })
      continue
    }
    if (continuation) previous.end = end
    else paragraphs.push({ start: line.index, end })
  }

  // Resolve references after collecting definitions, including forward ones.
  const token = /\\[\\!`<\[]|`+|<!--|!?\[((?:\\.|[^\\\[\]\r\n])*)\]/g
  const inline = /\(\s*(?:<([^<>\r\n]*)>|((?:\\.|[^\\()<>\s]|\((?:\\.|[^\\()\s])*\))*))(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^)\\])*\)))?\s*\)/y
  const reference = /\[((?:\\.|[^\\\[\]\r\n])*)\]/y
  for (const { start, end } of paragraphs) {
    const body = md.slice(start, end)
    token.lastIndex = 0
    let match
    while ((match = token.exec(body))) {
      if (match[0][0] === "\\") continue
      if (match[0][0] === "`") {
        // An unmatched run is literal. Only a run of the same length closes code.
        const ticks = /`+/g
        ticks.lastIndex = token.lastIndex
        let close
        while ((close = ticks.exec(body))) {
          if (close[0] === match[0]) {
            token.lastIndex = ticks.lastIndex
            break
          }
        }
        continue
      }
      if (match[0] === "<!--") {
        const close = body.indexOf("-->", token.lastIndex)
        if (close !== -1) token.lastIndex = close + 3
        continue
      }
      const image = match[0].startsWith("!")
      let destination: string
      if (body[token.lastIndex] === "(") {
        inline.lastIndex = token.lastIndex
        const link = inline.exec(body)
        if (!link) continue
        destination = link[1] ?? link[2]
        token.lastIndex = inline.lastIndex
      } else {
        reference.lastIndex = token.lastIndex
        const ref = reference.exec(body)
        const def = definitions.get(label(ref?.[1] || match[1]))
        if (!def) continue
        if (image) def.image = true
        else def.link = true
        destination = def.url
        if (ref) token.lastIndex = reference.lastIndex
      }
      if (image) images.push({ url: destination, start: start + match.index, end: start + token.lastIndex })
    }
  }
  return { images, definitions }
}

export function extractMediaImages(md: string): MediaOccurrence[] {
  return scanMarkdownImages(md).images.filter(({ url }) => MediaUrl.safeParse(url).success)
}

export function stripMarkdownImages(md: string) {
  const { images, definitions } = scanMarkdownImages(md)
  if (!images.length) return md
  const remove: Span[] = [...images]
  for (const def of definitions.values()) {
    if (def.image && !def.link) remove.push(def)
  }
  let text = ""
  let offset = 0
  for (const { start, end } of remove.sort((a, b) => a.start - b.start)) {
    text += md.slice(offset, start)
    offset = end
  }
  return text + md.slice(offset)
}
