import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { join } from "node:path"
import { afterEach, describe, it, type TestContext } from "node:test"
import { root } from "../apps/server/src/db"
import { summary } from "../apps/web/src/components/node-meta"
import { MediaImage, MarkdownPreview, reduceImageLoad } from "../apps/web/src/components/markdown"
import { drafts, setNodeComposing, cancelDraftFlush } from "../apps/web/src/lib/drafts"
import {
  bindEditorBridge, cancelNodeUploads, cancelProjectUploads, cancelUpload, dismissUpload, enqueueNodeImages,
  hasNodeUploadErrors, imageAlt, isNodeUploading, resetMediaQueues, retryUpload, subscribeMedia,
  uploadsFor, validateImageFile, waitForNodeUploads,
} from "../apps/web/src/lib/media"
import { extractMediaImages, MEDIA_MAX_BYTES, mediaUrl, stripMarkdownImages, type WorkNode } from "../packages/shared/src"

const web = createRequire(join(root, "apps/web/package.json"))
const { createElement } = web("react")
const { renderToStaticMarkup } = web("react-dom/server")
const pngId = "11111111-1111-4111-8111-111111111111"
const gifId = "22222222-2222-4222-8222-222222222222"
const pngUrl = mediaUrl(pngId)
const gifUrl = mediaUrl(gifId)
const originalFetch = globalThis.fetch

function card(id: string, bodyMd: string, revision = 1) {
  return { id, title: "标题", bodyMd, bodyRevision: revision, projectId: "project-1", nodeKind: "task" } as WorkNode
}

function bytes(name: string, type: string, size = 8) {
  return new File([new Uint8Array(size)], name, { type })
}

function when(ready: () => boolean) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      if (!ready()) return
      unsubscribe()
      resolve()
    }
    const unsubscribe = subscribeMedia(finish)
    finish()
  })
}

function install(t: TestContext, id: string, handler: typeof fetch) {
  t.after(() => {
    cancelDraftFlush(id)
    setNodeComposing(id, false)
    drafts.entries.delete(id)
    resetMediaQueues()
    globalThis.fetch = originalFetch
  })
  globalThis.fetch = handler
}

describe("图片上传队列、摘要与安全预览", () => {
  afterEach(() => {
    resetMediaQueues()
    globalThis.fetch = originalFetch
  })

  it("按顺序上传，失败项可单独重试且不重复已成功的图片", async (t) => {
    const id = "queue-order"
    drafts.receive(card(id, "前文"))
    const calls: string[] = []
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    let failGif = true
    install(t, id, async (_input, init) => {
      const type = new Headers(init?.headers).get("content-type") ?? ""
      if (String(_input).endsWith("/api/media")) {
        calls.push(type)
        if (type === "image/png") await gate
        if (type === "image/gif" && failGif) {
          failGif = false
          return new Response(JSON.stringify({ error: { code: "unsupported_media_type", message: "请上传有效的 PNG、JPEG、GIF 或 WebP 图片" } }), {
            status: 415,
            headers: { "content-type": "application/json" },
          })
        }
        return Response.json({ url: type === "image/png" ? pngUrl : gifUrl })
      }
      const body = JSON.parse(String(init?.body))
      return Response.json({ ...card(id, body.bodyMd), bodyRevision: 2 })
    })
    bindEditorBridge(id, { mode: () => "write", selection: () => ({ start: 2, end: 2 }), note: () => {} })
    const jobs = enqueueNodeImages(id, "project-1", [
      bytes("先到.png", "image/png"),
      bytes("失败.gif", "image/gif"),
    ], { body: "前文", start: 2, end: 2 })
    await when(() => calls.length === 1)
    assert.deepEqual(calls, ["image/png"])
    assert.equal(isNodeUploading(id), true)
    release()
    await when(() => hasNodeUploadErrors(id))
    await waitForNodeUploads(id)
    const afterFirst = drafts.entries.get(id)!.value.bodyMd
    assert.equal(afterFirst.includes(pngUrl), true)
    assert.equal(afterFirst.includes(gifUrl), false)
    assert.equal(uploadsFor(id).find((job) => job.id === jobs[1].id)?.message, "请上传有效的 PNG、JPEG、GIF 或 WebP 图片")
    retryUpload(jobs[1].id)
    await waitForNodeUploads(id)
    const body = drafts.entries.get(id)!.value.bodyMd
    assert.equal(body.split(pngUrl).length, 2)
    assert.equal(body.split(gifUrl).length, 2)
    const before = calls.length
    retryUpload(jobs[0].id)
    retryUpload(jobs[1].id)
    assert.equal(calls.length, before)
    assert.equal(drafts.entries.get(id)!.value.bodyMd, body)
    for (const item of jobs) {
      assert.equal(item.phase, "done")
      assert.equal(item.file, undefined)
      assert.equal(item.controller, undefined)
      assert.equal(item.initialBody, undefined)
    }
  })

  it("显式取消、归档和删除项目会丢掉迟到的上传结果", async (t) => {
    const id = "cancel-node"
    const other = "other-node"
    drafts.receive(card(id, "保持原文"))
    drafts.receive(card(other, "另一张"))
    let release: (response: Response) => void = () => {}
    const gate = new Promise<Response>((resolve) => { release = resolve })
    install(t, id, (input) => {
      if (String(input).endsWith("/api/media")) return gate
      return Promise.resolve(Response.json(card(id, "保持原文", 2)))
    })
    const [item] = enqueueNodeImages(id, "project-1", [bytes("迟到.png", "image/png")], { body: "保持原文", start: 0, end: 0 })
    const [projectItem] = enqueueNodeImages(other, "project-1", [bytes("项目.png", "image/png")], { body: "另一张", start: 0, end: 0 })
    cancelUpload(item.id)
    cancelProjectUploads("project-1")
    release(Response.json({ url: pngUrl }))
    await waitForNodeUploads(id)
    await waitForNodeUploads(other)
    for (const cancelled of [item, projectItem]) {
      assert.equal(cancelled.phase, "cancelled")
      assert.equal(cancelled.file, undefined)
      assert.equal(cancelled.controller, undefined)
      assert.equal(cancelled.initialBody, undefined)
      assert.deepEqual(uploadsFor(cancelled.nodeId), [])
    }
    assert.equal(drafts.entries.get(id)!.value.bodyMd, "保持原文")
    assert.equal(drafts.entries.get(other)!.value.bodyMd, "另一张")
    cancelDraftFlush(other)
    drafts.entries.delete(other)
  })

  it("归档单个节点时取消该节点的上传", async (t) => {
    const id = "archive-node"
    drafts.receive(card(id, "原文"))
    let release: (response: Response) => void = () => {}
    install(t, id, (input) => String(input).endsWith("/api/media")
      ? new Promise<Response>((resolve) => { release = resolve })
      : Promise.resolve(Response.json(card(id, "原文", 2))))
    enqueueNodeImages(id, null, [bytes("归档.png", "image/png")], { body: "原文", start: 0, end: 0 })
    cancelNodeUploads(id)
    release(Response.json({ url: pngUrl }))
    await waitForNodeUploads(id)
    assert.equal(drafts.entries.get(id)!.value.bodyMd, "原文")
    assert.equal(hasNodeUploadErrors(id), false)
  })

  it("替换选区、在新输入后插入，预览和未挂载时追加到末尾", async (t) => {
    const id = "anchor"
    const snapshot = card(id, "hello")
    drafts.receive(snapshot)
    const live = { start: 1, end: 4 }
    let mode: "write" | "preview" | "split" = "write"
    install(t, id, async (input, init) => {
      if (String(input).endsWith("/api/media")) return Response.json({ url: pngUrl })
      const body = JSON.parse(String(init?.body))
      return Response.json({ ...snapshot, bodyMd: body.bodyMd, bodyRevision: 2 })
    })
    bindEditorBridge(id, {
      mode: () => mode,
      selection: () => live,
      note: () => {},
    })
    enqueueNodeImages(id, null, [bytes("现场.png", "image/png")], { body: "hello", start: 1, end: 4 })
    await waitForNodeUploads(id)
    const replaced = drafts.entries.get(id)!.value.bodyMd
    assert.equal(replaced.startsWith("h![现场](" + pngUrl + ")o"), true)

    drafts.entries.delete(id)
    drafts.receive(card(id, "hello"))
    resetMediaQueues()
    bindEditorBridge(id, { mode: () => mode, selection: () => live, note: () => {} })
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    globalThis.fetch = async (input, init) => {
      if (String(input).endsWith("/api/media")) {
        await gate
        return Response.json({ url: gifUrl })
      }
      const body = JSON.parse(String(init?.body))
      return Response.json({ ...snapshot, bodyMd: body.bodyMd, bodyRevision: 3 })
    }
    enqueueNodeImages(id, null, [bytes("补充.gif", "image/gif")], { body: "hello", start: 5, end: 5 })
    drafts.edit(drafts.entries.get(id)!.snapshot, { bodyMd: "helloXY" }, drafts.entries.get(id))
    live.start = 5
    live.end = 7
    release()
    await waitForNodeUploads(id)
    assert.equal(drafts.entries.get(id)!.value.bodyMd, "hello![" + "补充](" + gifUrl + ")XY")

    drafts.entries.delete(id)
    drafts.receive(card(id, "hello"))
    mode = "preview"
    globalThis.fetch = async (input, init) => {
      if (String(input).endsWith("/api/media")) return Response.json({ url: pngUrl })
      const body = JSON.parse(String(init?.body))
      return Response.json({ ...snapshot, bodyMd: body.bodyMd, bodyRevision: 4 })
    }
    enqueueNodeImages(id, null, [bytes("末尾.png", "image/png")], { body: "hello", start: 0, end: 5 })
    await waitForNodeUploads(id)
    assert.equal(drafts.entries.get(id)!.value.bodyMd, "hello\n\n![末尾](" + pngUrl + ")")

    drafts.entries.delete(id)
    drafts.receive(card(id, "hello"))
    bindEditorBridge(id, null)
    enqueueNodeImages(id, null, [bytes("脱离.png", "image/png")], { body: "hello", start: 1, end: 1 })
    await waitForNodeUploads(id)
    assert.equal(drafts.entries.get(id)!.value.bodyMd, "hello\n\n![脱离](" + pngUrl + ")")
  })

  it("输入法组词期间先等待，结束后再插入", async (t) => {
    const id = "ime"
    drafts.receive(card(id, "原文"))
    install(t, id, async (input, init) => {
      if (String(input).endsWith("/api/media")) return Response.json({ url: pngUrl })
      const body = JSON.parse(String(init?.body))
      return Response.json(card(id, body.bodyMd, 2))
    })
    bindEditorBridge(id, { mode: () => "write", selection: () => ({ start: 2, end: 2 }), note: () => {} })
    setNodeComposing(id, true)
    enqueueNodeImages(id, null, [bytes("组词.png", "image/png")], { body: "原文", start: 2, end: 2 })
    await when(() => uploadsFor(id).some((job) => job.phase === "waiting_ime"))
    assert.equal(drafts.entries.get(id)!.value.bodyMd, "原文")
    assert.equal(isNodeUploading(id), true)
    setNodeComposing(id, false)
    await waitForNodeUploads(id)
    assert.match(drafts.entries.get(id)!.value.bodyMd, /!\[[^\]]*\]\(\/api\/media\//)
  })

  it("关闭后上传完成，重新读取卡片时已重开并开始组词，等待选词后只写入最新草稿一次", async (t) => {
    const id = "reopened-ime"
    const old = card(id, "旧正文")
    drafts.receive(old)
    const requested = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    install(t, id, async (input, init) => {
      if (String(input) === "/api/media") {
        assert.equal(new Headers(init?.headers).get("content-type"), "application/octet-stream")
        return Response.json({ url: pngUrl })
      }
      assert.equal(String(input), "/api/nodes/" + id)
      requested.resolve()
      return response.promise
    })
    const [job] = enqueueNodeImages(id, null, [bytes("现场.png", "")], { body: old.bodyMd, start: 0, end: 0 })
    drafts.close(id)
    assert.ok(!drafts.entries.has(id))
    await requested.promise
    const reopened = drafts.receive(card(id, "新正文", 2))
    bindEditorBridge(id, { mode: () => "write", selection: () => ({ start: 5, end: 5 }), note: () => {} })
    setNodeComposing(id, true)
    response.resolve(Response.json({ node: old }))
    await when(() => job.phase !== "uploading")
    assert.equal(job.phase, "waiting_ime")
    assert.equal(drafts.entries.get(id), reopened)
    assert.equal(reopened.value.bodyMd, "新正文")
    setNodeComposing(id, false)
    drafts.edit(reopened.snapshot, { bodyMd: "新正文中文" }, reopened)
    await waitForNodeUploads(id)
    assert.equal(job.phase, "done")
    assert.equal(drafts.entries.get(id)?.revision, 2)
    assert.equal(drafts.entries.get(id)?.value.bodyMd, "新正文中文![现场](" + pngUrl + ")")
  })

  it("空文件、类型和大小在本地拦截，alt 会去掉换行并转义括号", () => {
    const empty = bytes("空.png", "image/png", 0)
    const odd = bytes("说明.bmp", "image/bmp")
    const huge = bytes("大.png", "image/png", MEDIA_MAX_BYTES + 1)
    assert.equal(validateImageFile(empty), "图片是空的，无法上传")
    assert.equal(validateImageFile(odd), "只支持 PNG、JPEG、GIF 和 WebP")
    assert.equal(validateImageFile(huge), "图片不能超过 8 MiB")
    assert.equal(validateImageFile(bytes("未标类型.png", "")), undefined)
    assert.equal(imageAlt(bytes("image.png", "image/png")), "截图")
    assert.equal(imageAlt(bytes("", "image/png")), "截图")
    assert.equal(imageAlt(new File([new Uint8Array(4)], "a]\n[b.png", { type: "image/png" })), "a\\] \\[b")
    const id = "reject"
    drafts.receive(card(id, ""))
    const jobs = enqueueNodeImages(id, null, [empty, odd], { body: "", start: 0, end: 0 })
    assert.deepEqual(jobs.map((job) => job.phase), ["error", "error"])
    assert.equal(isNodeUploading(id), false)
    for (const job of jobs) dismissUpload(job.id)
    assert.deepEqual(uploadsFor(id), [])
    drafts.entries.delete(id)
  })

  it("摘要去掉图片语法，只剩图片时显示图片", () => {
    const local = "![" + "封面](" + pngUrl + ")"
    assert.equal(summary("普通一行"), "普通一行")
    assert.equal(summary("# 标题\n\n" + local), "标题")
    assert.equal(summary(local + "\n\n后文"), "后文")
    assert.equal(summary("- [x] 待办"), "待办")
    assert.equal(summary(local), "图片")
    assert.equal(summary("![封面][shot]\n\n[shot]: " + pngUrl), "图片")
    assert.equal(summary("先看 ![现场][shot] 这句\n\n[shot]: " + pngUrl), "先看  这句")
    const alt = imageAlt(bytes("卡片[前].png", "image/png"))
    assert.equal(summary("![" + alt + "](" + pngUrl + ")"), "图片")
    assert.equal(summary("- ![外部](https://example.org/a(b).png)"), "图片")
    for (const ref of ["![img]", "![img][]", "![任意][Img]"]) {
      const def = "[img]: https://example.org/picture.png"
      assert.equal(summary(ref + "\n\n" + def), "图片")
      assert.equal(summary(def + "\n\n" + ref + " 正文"), "正文")
      assert.equal(stripMarkdownImages(ref + " [链接][img]\n\n" + def), " [链接][img]\n\n" + def)
    }
    for (const code of ["`" + local + "`", "```md\n" + local + "\n```", "    " + local, "<!-- " + local + " -->"]) {
      assert.equal(stripMarkdownImages(code), code)
      assert.equal(summary(code), code.split("\n")[0].trim())
    }
  })

  it("列表、代码、HTML 注释和引用的图片提取与实际 Markdown 预览一致", () => {
    const image = "![图](" + pngUrl + ")"
    const visible = "![可见](" + gifUrl + ")"
    for (const text of [
      "- 条目\n\n    " + image, "1. 条目\n\n    " + image,
      "- 条目\n  - 内层\n\n      " + image, "- 条目\n\n      " + image,
      "    " + image, "引言\n\n\t" + image, "引言\n    " + image,
      "```md\n" + image + "\n```\n" + visible, "`" + image + "` " + visible,
      "<!-- " + image + " -->", "<!--\n" + image + "\n\n" + image + "\n-->\n" + visible,
      "正文 <!-- " + image + " --> " + visible, "正文 <!--\n" + image + "\n--> " + visible,
      "`<!--` " + visible, "```\n<!--\n```\n" + visible,
      "<!--\n[ref]: " + pngUrl + "\n-->\n![ref]", "[ref]: " + pngUrl + "\n\n![ref]",
      "标题\n[ref]: " + pngUrl + "\n\n![ref]", "标题\n\n[ref]: " + pngUrl + "\n\n![ref]",
    ]) {
      const html = renderToStaticMarkup(createElement(MarkdownPreview, { text, localMediaOnly: true }))
      const rendered = Array.from(html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g), (match) => match[1])
      assert.deepEqual(extractMediaImages(text).map(({ url }) => url), rendered, text)
    }
  })

  it("本地媒体预览拦截外部地址，失败态可重试", () => {
    const text = [
      "![外链](https://evil.example/a.png)",
      "![相对](//evil.example/b.png)",
      "![接口](/api/nodes/secret)",
      "![查询](" + pngUrl + "?x=1)",
      "![](https://evil.example/plain.png)",
      "![](" + pngUrl + ")",
    ].join("\n\n")
    const html = renderToStaticMarkup(createElement(MarkdownPreview, { text, localMediaOnly: true }))
    assert.equal(html.match(/<img\b/g)?.length ?? 0, 1)
    assert.match(html, new RegExp("src=\"" + pngUrl.replaceAll("/", "\\/") + "\""))
    assert.match(html, /外链/)
    assert.match(html, /相对/)
    assert.match(html, /接口/)
    assert.match(html, /已拦截的外部图片/)
    assert.doesNotMatch(html, /src="https:|src="\/\/|src="\/api\/nodes|src="[^"]*\?/)
    const open = renderToStaticMarkup(createElement(MarkdownPreview, { text: "![](https://cdn.example/a.png)" }))
    assert.match(open, /<img\b/)
    const failed = renderToStaticMarkup(createElement(MediaImage, {
      src: pngUrl, alt: "现场", localMediaOnly: true, initialFailed: true,
    }))
    assert.doesNotMatch(failed, /<img\b/)
    assert.match(failed, /现场/)
    assert.match(failed, /重试/)
    assert.deepEqual(reduceImageLoad({ failed: true, attempt: 0, loaded: false }, "retry"), {
      failed: false, attempt: 1, loaded: false,
    })
    assert.deepEqual(reduceImageLoad({ failed: false, attempt: 1, loaded: false }, "load"), {
      failed: false, attempt: 1, loaded: true,
    })
  })
})
