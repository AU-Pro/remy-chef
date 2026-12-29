import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  knobOffset,
  padLevel,
  padPosition,
  ratingFromPadPoint,
} from "../apps/web/src/features/inspector/priority-pad"

describe("四象限滑块映射", () => {
  it("盘内 6×6 均匀分档，中线落在 50%", () => {
    const box = { left: 0, top: 0, width: 180, height: 180 }
    const seen = new Set<string>()
    for (let importance = 1; importance <= 6; importance++) {
      for (let urgency = 1; urgency <= 6; urgency++) {
        const x = padPosition(urgency) * box.width
        const y = (1 - padPosition(importance)) * box.height
        assert.deepEqual(ratingFromPadPoint(x, y, box), { importance, urgency })
        seen.add(importance + "," + urgency)
        assert.equal(padLevel((urgency - 1) / 6 + 0.01), urgency)
      }
    }
    assert.equal(seen.size, 36)
    assert.equal(padPosition(1), 0.5 / 6)
    assert.equal(padPosition(6), 5.5 / 6)
    assert.ok(Math.abs((padPosition(3) + padPosition(4)) / 2 - 0.5) < 1e-9)
  })

  it("含 0 的 13 个状态停靠在轴边界，双零落在原点", () => {
    assert.deepEqual(knobOffset(0, 0), { x: 0, y: 1 })
    for (let urgency = 1; urgency <= 6; urgency++) {
      assert.deepEqual(knobOffset(0, urgency), { x: padPosition(urgency), y: 1 })
    }
    for (let importance = 1; importance <= 6; importance++) {
      assert.deepEqual(knobOffset(importance, 0), { x: 0, y: 1 - padPosition(importance) })
    }
    assert.equal(padLevel(0), 1)
    assert.equal(padLevel(1), 6)
    assert.equal(padLevel(-1), 1)
    assert.equal(padLevel(2), 6)
  })
})
