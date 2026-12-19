import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  DENSITY_KEY,
  createDensityAccumulator,
  readStoredDensity,
  stepDensity,
  wheelPixels,
} from "../apps/web/src/features/board/use-board-density"

describe("看板密度", () => {
  it("滚轮单位按行和页换算，非法本地值回到标准档", () => {
    assert.equal(wheelPixels(3, 0, 800), 3)
    assert.equal(wheelPixels(2, 1, 800), 32)
    assert.equal(wheelPixels(1, 2, 800), 800)
    const memory = new Map<string, string>()
    const store = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => { memory.set(key, value) },
    }
    Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true })
    store.setItem(DENSITY_KEY, "huge")
    assert.equal(readStoredDensity(), "standard")
    store.setItem(DENSITY_KEY, "compact")
    assert.equal(readStoredDensity(), "compact")
  })

  it("同向累计 60px 才切档，反向或空闲会清零，边界不循环", () => {
    const acc = createDensityAccumulator()
    assert.equal(acc.wheel(40, 0), 0)
    assert.equal(acc.wheel(30, 20), -1)
    assert.equal(acc.wheel(80, 40), 0)
    assert.equal(acc.wheel(-40, 400), 0)
    assert.equal(acc.wheel(-30, 410), 1)
    assert.equal(stepDensity("compact", -1), "compact")
    assert.equal(stepDensity("expanded", 1), "expanded")
    assert.equal(stepDensity("standard", 1), "expanded")
  })

  it("Safari 手势按 1.15 / 0.87 切档，期间忽略重复 wheel", () => {
    const acc = createDensityAccumulator()
    acc.gestureStart(1)
    assert.equal(acc.wheel(-80, 10), 0)
    assert.equal(acc.gestureChange(1.15, 20), 1)
    acc.gestureEnd()
    acc.gestureStart(1)
    assert.equal(acc.gestureChange(0.87, 400), -1)
  })
})
