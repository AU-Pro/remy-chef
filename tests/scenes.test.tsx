import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { describe, it } from "node:test"
import { stages } from "../packages/shared/src"
import * as icons from "../apps/web/src/components/scenes/rubber-hose-icons"
import { scenePhase, StageScene } from "../apps/web/src/features/board/stage-scene"
import { RecipeRemy, TaskFlame } from "../apps/web/src/features/canvas/canvas-effects"
import { KitchenScene, TableScene } from "../apps/web/src/features/header/header-scenes"
import { artAssets, boardStages, headerLayers, nodeKinds, uiIcons } from "./art-assets.mjs"

const web = createRequire(new URL("../apps/web/package.json", import.meta.url))
const { createElement } = web("react")
const { renderToStaticMarkup: render } = web("react-dom/server")
const publicDir = new URL("../apps/web/public/", import.meta.url)

function decorativeImages(html: string) {
  const images = html.match(/<img\b[^>]*>/g) ?? []
  assert.ok(images.length)
  for (const tag of images) {
    for (const attribute of ['alt=""', 'aria-hidden="true"', 'draggable="false"']) assert.ok(tag.includes(attribute), tag)
  }
  return images
}
function staticScene(html: string) {
  assert.match(html, /data-scene-static="true"/)
  assert.match(html, /data-scene-playing="false"/)
}

describe("Rubber Hose 产品资产", () => {
  it("97 张 PNG 的签名、IHDR 宽高与 RGBA 色型符合交付清单", () => {
    const actual = readdirSync(publicDir, { recursive: true }).filter((f) => f.endsWith(".png")).sort()
    assert.equal(artAssets.length, 97)
    assert.deepEqual(actual, artAssets.map(([path]) => path).sort())
    assert.deepEqual(readdirSync(new URL("cursors/", publicDir)).sort(), ["pencil.png", "pencil@2x.png"])
    for (const [path, width, height] of artAssets) {
      const bytes = readFileSync(new URL(path, publicDir))
      assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", path)
      assert.equal(bytes.toString("ascii", 12, 16), "IHDR", path)
      assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20), bytes[25]], [width, height, 6], path)
    }
  })
  it("顶栏在单个 SVG 中按画面顺序装入高清原图，静帧保留前后景与道具", () => {
    for (const [Component, layers, effects] of [
      [KitchenScene, headerLayers.kitchen, ["simmer", "broth-bubble", "broth-pop", "burner", "spoon-lift", "spoon-glint"]],
      [TableScene, headerLayers.tabletop, ["recipe-write", "recipe-ink", "table-glint"]],
    ] as const) {
      const html = render(createElement(Component))
      staticScene(html)
      assert.match(html, /^<span class="header-art [^"]+" aria-hidden="true"/)
      assert.equal(html.match(/<svg\b/g)?.length, 1)
      assert.match(html, /<svg [^>]*viewBox="-12 0 240 120"[^>]*width="100%"[^>]*focusable="false"/)
      assert.doesNotMatch(html, /<(?:img|animate\w*|text|foreignObject)\b|tabindex=|data-corner=/i)
      assert.deepEqual(html.match(/scene-depth \w+/g), ["scene-depth back", "scene-depth middle", "scene-depth front"])
      const images = [...html.matchAll(/<image [^>]*href="\/([^"]+)" width="(\d+)" height="(\d+)"/g)]
      assert.deepEqual(images.map(([, path, w, h]) => [path, Number(w), Number(h)]),
        layers.map((path) => artAssets.find(([asset]) => asset === path)))
      for (const effect of ["steam-curl", ...effects]) assert.ok(html.includes(`class="${effect}"`), effect)
    }
  })
  it("同时渲染两套顶栏时墨迹裁剪和道具渐变分别引用自己的定义", () => {
    const html = render(createElement("div", null,
      createElement(TableScene), createElement(KitchenScene), createElement(TableScene), createElement(KitchenScene)))
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id)
    assert.equal(new Set(ids).size, ids.length)
    assert.equal(html.match(/<clipPath /g)?.length, 2)
    const references = [...html.matchAll(/url\(#([^)]+)\)/g)].map(([, id]) => id)
    assert.deepEqual(references.sort(), ids.sort())
  })
  it("十四种功能图标和五种卡片有两个图像密度，且只由外层控件朗读", () => {
    const components = [icons.MenuCanvasIcon, icons.KitchenBoardIcon, icons.ScratchpadIcon, icons.MiniMapIcon,
      icons.ThemeSunIcon, icons.ThemeMoonIcon, icons.DockSwitchIcon, icons.WorkbenchSettingsIcon, icons.NewTaskIcon,
      icons.FridgeIcon, icons.SendT3Icon, icons.LocateIcon, icons.MoreIcon, icons.PaintBrushIcon]
    assert.equal(uiIcons.length, components.length)
    const pairs = [
      ...uiIcons.map((name, i) => ["ui/" + name, components[i]] as const),
      ...nodeKinds.map((name: keyof typeof icons.kindIcons) => ["kind/kind-" + name, icons.kindIcons[name]] as const),
    ]
    for (const [name, Component] of pairs) {
      const [img] = decorativeImages(render(createElement(Component)))
      assert.ok(img.includes(`srcSet="/icons/${name}-24.png 1x, /icons/${name}-48.png 2x"`))
      assert.ok(img.includes('data-icon="inline-start"'))
    }
  })
  it("八种阶段均显示固定尺寸的完整道具，源卡和拖影使用同一相位", () => {
    assert.deepEqual(boardStages, stages)
    const phases = Array.from({ length: 128 }, (_, i) => scenePhase("任务" + i))
    assert.ok(phases.every((p) => p >= 0 && p <= 3000) && new Set(phases).size > 1)
    for (const stage of stages) {
      for (const paused of [false, true]) {
        const html = render(createElement(StageScene, { taskId: "相同", stage, stageVersion: 2, paused }))
        staticScene(html)
        const imgs = decorativeImages(html)
        assert.equal(imgs.length, 1)
        for (const attr of ['width="50"', 'height="50"', 'loading="lazy"', 'decoding="async"',
          `srcSet="/scenes/stage/${stage}.png 2x, /scenes/stage/${stage}@2x.png 3x"`]) assert.ok(imgs[0].includes(attr))
        assert.ok(html.includes("--scene-phase:-" + scenePhase("相同") + "ms"))
        assert.doesNotMatch(html, /completion-star/)
      }
    }
  })
  it("空画布两个 216×144 贴合图层与执行火焰在 SSR 时静止", () => {
    const html = render(createElement(RecipeRemy))
    staticScene(html)
    const imgs = decorativeImages(html)
    assert.equal(imgs.length, 2)
    for (const [index, name] of ["recipe-remy", "recipe-remy-ideas"].entries()) {
      assert.ok(imgs[index].includes(`srcSet="/brand/${name}.png 1x, /brand/${name}@2x.png 2x"`))
      assert.match(imgs[index], /width="216" height="144"/)
    }
    staticScene(render(createElement(TaskFlame)))
  })
})
