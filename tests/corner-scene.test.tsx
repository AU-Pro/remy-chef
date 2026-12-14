import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { describe, it } from "node:test"
import { CornerScene } from "../apps/web/src/components/scenes/corner-scene"

const web = createRequire(new URL("../apps/web/package.json", import.meta.url))
const { createElement } = web("react")
const { renderToStaticMarkup: render } = web("react-dom/server")

describe("工作区角落插画", () => {
  const stories = {
    cryo: ["corner-catch", "corner-cube"],
    scratchpad: ["corner-pencil", "corner-scribble"],
  }

  for (const [kind, layers] of Object.entries(stories)) {
    it(`${kind} 在宿主指定的宽度内输出静态矢量画面，动效图层互相独立`, () => {
      const html = render(createElement(CornerScene, { kind, className: "w-28" }))
      assert.match(html, /^<span class="corner-scene w-28"/)
      assert.ok(html.includes(`data-corner="${kind}"`))
      assert.match(html, /aria-hidden="true"/)
      assert.match(html, /data-scene-playing="false"/)
      assert.match(html, /data-scene-static="true"/)
      assert.match(html, /<svg [^>]*viewBox="0 0 216 120"[^>]*width="100%"/)
      assert.match(html, /focusable="false"/)
      assert.doesNotMatch(html, /<(?:img|image|animate\w*|text|foreignObject)\b|tabindex=/i)
      for (const layer of ["corner-blink", ...layers]) assert.ok(html.includes(`class="${layer}"`), layer)
    })
  }
})
