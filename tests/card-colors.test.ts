import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { CardSwatch } from "../packages/shared/src"
import {
  cardColorLabel,
  cardSwatches,
  displayTone,
  projectColorOf,
  regularizeHex,
  safeCardColor,
  swatchTone,
} from "../apps/web/src/components/card-colors"

describe("卡片调色板", () => {
  it("14 色顺序与契约一致，名称可安全查表", () => {
    assert.deepEqual([...cardSwatches], [...CardSwatch.options])
    assert.equal(cardSwatches.length, 14)
    assert.deepEqual(swatchTone("muted"), { light: "#64748B", dark: "#94A3B8" })
    assert.deepEqual(swatchTone("destructive"), { light: "#F43F5E", dark: "#FB7185" })
    assert.deepEqual(swatchTone("plum"), { light: "#AD45BF", dark: "#D88AEC" })
    assert.equal(cardColorLabel("blue"), "海蓝")
    assert.equal(cardColorLabel(null), "跟随项目")
  })

  it("项目预设走 Tailwind 500/400，HEX 规整，无项目回落 muted，散列保持稳定", () => {
    assert.deepEqual(projectColorOf({ id: "p1", color: "rose" }, "p1"), { light: "#F43F5E", dark: "#FB7185" })
    assert.deepEqual(projectColorOf({ id: "p1", color: "blue" }, "p1"), { light: "#3B82F6", dark: "#60A5FA" })
    const hex = projectColorOf({ id: "p1", color: "#112233" }, "p1")
    assert.equal(hex.light, regularizeHex("#112233", "light"))
    assert.equal(hex.dark, regularizeHex("#112233", "dark"))
    assert.deepEqual(projectColorOf(null, null), swatchTone("muted"))
    const hashed = projectColorOf({ id: "weekly-menu", color: null }, "weekly-menu")
    assert.notDeepEqual(hashed, swatchTone("muted"))
    assert.deepEqual(projectColorOf({ id: "weekly-menu", color: null }, "weekly-menu"), hashed)
  })

  it("极端 HEX 按主题限制亮度与彩度，无彩色保持中性，不改写入值语义", () => {
    const dark = regularizeHex("#000000", "light")
    const bright = regularizeHex("#FFFFFF", "dark")
    const neon = regularizeHex("#00FF00", "light")
    assert.match(dark, /^#[0-9A-F]{6}$/)
    assert.notEqual(dark, "#000000")
    assert.notEqual(bright, "#FFFFFF")
    assert.notEqual(neon, "#00FF00")
    const gray = regularizeHex("#808080", "light")
    assert.equal(gray.slice(1, 3), gray.slice(3, 5))
    assert.equal(gray.slice(3, 5), gray.slice(5, 7))
    assert.deepEqual(displayTone("#00ff00").light, neon)
  })

  it("异常字符串安全降级，不把原型键或 CSS 表达式当成颜色", () => {
    for (const bad of ["__proto__", "constructor", "prototype", "var(--primary)", "blue;background:red", "#12345", "rgb(0,0,0)", ""]) {
      assert.equal(safeCardColor(bad), null, bad)
      assert.deepEqual(displayTone(bad), swatchTone("muted"), bad)
      assert.equal(cardColorLabel(bad), "跟随项目", bad)
    }
    assert.equal(safeCardColor("#12aBcD"), "#12ABCD")
  })
})
