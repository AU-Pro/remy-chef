import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { cryoQuery, defaultCryoThresholds, mergeSuggestion, reminderInput } from "../packages/shared/src"
import { run, withTransaction, type DB } from "../apps/server/src/db"
import { listCryoNodes, recordReminder, scanCryo, startCryoScan, suggestMerge } from "../apps/server/src/domain/cryo"
import { context } from "../apps/server/src/domain/model"
import { archive, freeze, merge } from "../apps/server/src/domain/nodes"
import { setup } from "./support"

const day = 86_400_000
function age(db: DB, id: string, days: number) {
  const iso = new Date(Date.now() - days * day).toISOString()
  run(db, "UPDATE nodes SET last_progress_at=? WHERE id=?", iso, id)
  return iso
}
const agent = (db: DB) => context(db, { actorKind: "agent", actorId: "test", source: "mcp" })

describe("冷藏室与巡检", () => {
  it("按整天分档，左闭右开，查询与工作台使用同一套阈值", async (t) => {
    const { db, make, req } = setup(t)
    const ages = [0, 6, 7, 13, 14, 29, 30]
    for (const days of ages) {
      const n = await make("proposal", days.toString())
      age(db, n.id, days)
    }
    const all = listCryoNodes(db, cryoQuery.parse({}))
    assert.deepEqual(all.thresholds, defaultCryoThresholds)
    assert.deepEqual(all.nodes.map((n) => n.days), ages.reverse())
    assert.deepEqual(all.nodes.map((n) => n.level),
      ["freezeDried", "frozen", "frozen", "chilled", "chilled", "dry", "dry"])
    assert.deepEqual(await req("GET", "/cryo?level=chilled&projectId=none"),
      listCryoNodes(db, { level: "chilled", projectId: null }))
    assert.equal(listCryoNodes(db, { level: "chilled" }).nodes.length, 2)
    await req("GET", "/cryo?level=completed", undefined, 422)
    await req("GET", "/cryo?actor=agent", undefined, 422)
    const valid = { chilled: 2, frozen: 6, freezeDried: 13 }
    for (const value of [{ ...valid, chilled: 0 }, { ...valid, frozen: 2 }, { ...valid, frozen: 6.1 },
      { ...valid, freezeDried: 5 }, { ...valid, admin: true }]) {
      await req("PUT", "/cryo/thresholds", value, 422)
    }
    await req("PUT", "/cryo/thresholds", valid)
    assert.deepEqual(listCryoNodes(db, { level: "frozen" }).nodes.map((n) => n.days), [7, 6])
    assert.deepEqual((await req("GET", "/cryo")).thresholds, valid)
    assert.deepEqual(await req("POST", "/cryo/scan", {}), { reminders: 6 })
    await req("PUT", "/cryo/thresholds", defaultCryoThresholds)
    assert.equal(listCryoNodes(db, {}).nodes.filter((item) => item.reminder).length, 3)
    assert.equal(scanCryo(db).reminders, 0)
  })

  it("手动冻、解冻与自动变冷都不改写实际推进时间，解冻后重新计时", async (t) => {
    const { db, make, req } = setup(t)
    const n = await make("task", "周报")
    const input = { nodeIds: [n.id] }
    const item = () => listCryoNodes(db, {}).nodes[0]
    assert.deepEqual([item().borderWidth, item().borderColor], [0, null])
    await req("PATCH", "/nodes/" + n.id, {
      cardColor: "citron", cardWash: "deeper", borderWidth: 3, borderColor: "#0012ab", importance: 5, urgency: 6,
    })
    await req("POST", "/evolution/unfreeze", input, 409)
    await req("POST", "/evolution/freeze", input)
    const frozen = item()
    assert.deepEqual([frozen.borderWidth, frozen.borderColor], [3, "#0012ab"])
    assert.deepEqual([frozen.cardColor, frozen.cardWash, frozen.importance, frozen.urgency], ["citron", "deeper", 5, 6])
    assert.equal(item().status, "snoozed")
    assert.equal(item().level, "frozen")
    assert.equal(item().lastProgressAt, n.lastProgressAt)
    await req("POST", "/evolution/unfreeze", input)
    const dry = (await req("GET", "/cryo?level=dry")).nodes[0]
    assert.deepEqual([dry.borderWidth, dry.borderColor], [3, "#0012ab"])
    assert.deepEqual([dry.cardColor, dry.cardWash, dry.importance, dry.urgency], ["citron", "deeper", 5, 6])
    assert.equal(item().level, "dry")
    assert.equal(item().status, "open")
    assert.equal(item().cryoOverride, "thawed")
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() })
    t.mock.timers.tick(14 * day)
    assert.equal(item().level, "frozen")
    assert.equal(item().status, "open")
    assert.equal(scanCryo(db).reminders, 1)
    assert.ok(item().reminder)
    t.mock.timers.reset()
    const other = await make("idea", "旧提案")
    const progress = age(db, other.id, 32)
    await req("POST", "/evolution/unfreeze", { nodeIds: [other.id] })
    const thawed = listCryoNodes(db, {}).nodes.find(({ id }) => id === other.id)!
    assert.equal(thawed.lastProgressAt, progress)
    assert.equal(thawed.days, 0)
    assert.equal(thawed.level, "dry")
  })

  it("启动与每小时自动巡检，重复执行不追加，停止后不再运行", async (t) => {
    const { db, make, req } = setup(t)
    const old = await make("idea", "对账")
    const same = await make("proposal", "对账")
    const foreign = await req("POST", "/projects", { name: "另一个项目" }, 201)
    await make("proposal", "对账", foreign.id)
    const hidden = await make("note", "已归档")
    age(db, hidden.id, 31)
    await req("DELETE", "/nodes/" + hidden.id)
    age(db, old.id, 30)
    const count = () => db.prepare("SELECT COUNT(*) AS n FROM activity_events WHERE type LIKE 'cryo.%'").get()!.n
    t.mock.timers.enable({ apis: ["setInterval"] })
    const stop = startCryoScan(db)
    const current = listCryoNodes(db, {})
    assert.ok(current.lastScanAt)
    assert.equal(current.suggestions.length, 1)
    assert.deepEqual(current.suggestions[0].nodeIds, [old.id, same.id])
    assert.equal(current.nodes.length, 3)
    assert.equal(current.nodes.filter((n) => n.reminder).length, 1)
    assert.equal(count(), 2)
    await req("POST", "/cryo/scan", { actor: "human" }, 422)
    assert.equal((await req("POST", "/cryo/scan", {})).reminders, 0)
    assert.equal(count(), 2)
    age(db, same.id, 18)
    t.mock.timers.tick(3_600_000)
    assert.equal(count(), 3)
    await req("PATCH", "/nodes/" + old.id, { bodyMd: "已更新", expectedBodyRevision: 1 })
    assert.equal(listCryoNodes(db, {}).nodes.find((item) => item.id === old.id)?.reminder, null)
    stop()
    age(db, old.id, 15)
    t.mock.timers.tick(3_600_000)
    assert.equal(count(), 3)
    assert.equal(scanCryo(db).reminders, 1)
    assert.equal(count(), 4)
  })

  it("Agent 只记提醒和同项目建议，正式合并保留全部来源并移除过期建议", async (t) => {
    const { db, make, req } = setup(t)
    const a = await make("idea", "甲")
    const b = await make("proposal", "乙")
    const task = await make("task", "做事")
    const other = await req("POST", "/projects", { name: "其他" }, 201)
    const foreign = await make("proposal", "丙", other.id)
    const c = agent(db)
    const suggest = (nodeIds: string[]) => withTransaction(db, () =>
      suggestMerge(c, mergeSuggestion.parse({ nodeIds, summary: "同一需求" })))
    assert.throws(() => suggest([a.id, a.id]))
    assert.throws(() => suggest([a.id, task.id]), /同一工作空间/)
    assert.throws(() => suggest([a.id, foreign.id]), /同一工作空间/)
    assert.throws(() => mergeSuggestion.parse({ nodeIds: [a.id, b.id], summary: "a", confirm: true }))
    assert.throws(() => reminderInput.parse({ nodeId: a.id, summary: "  " }))
    const first = suggest([a.id, b.id])
    assert.equal(suggest([b.id, a.id]).id, first.id)
    const reminder = () => withTransaction(db, () => recordReminder(c,
      reminderInput.parse({ nodeId: a.id, summary: "检查来源" })))
    assert.equal(reminder().created, true)
    assert.equal(reminder().created, false)
    const formal = { sourceIds: [a.id, b.id], title: "正式需求" }
    assert.throws(() => merge(c, formal), /人工确认/)
    assert.throws(() => archive(c, a.id), /人工确认/)
    assert.throws(() => freeze(c, [a.id], false), /人工确认/)
    const initial = await req("GET", "/cryo")
    assert.equal(initial.suggestions.length, 1)
    assert.equal(listCryoNodes(db, { projectId: other.id }).suggestions.length, 0)
    assert.equal((await req("GET", "/canvas?space=none")).edges.length, 0)
    assert.deepEqual(db.prepare("SELECT actor_kind FROM activity_events WHERE type LIKE 'cryo.%'").all()
      .map((row) => row.actor_kind), ["agent", "agent"])
    await req("POST", "/evolution/freeze", { nodeIds: [b.id] })
    assert.equal(listCryoNodes(db, {}).suggestions.length, 0)
    assert.throws(() => suggest([a.id, b.id]), /同一工作空间/)
    await req("POST", "/evolution/unfreeze", { nodeIds: [b.id] })
    const result = await req("POST", "/evolution/merge", formal, 201)
    assert.equal((await req("GET", "/nodes/" + result.id)).sources.length, 2)
    assert.equal(listCryoNodes(db, {}).suggestions.length, 0)
    assert.equal(listCryoNodes(db, {}).nodes.some((n) => n.id === a.id || n.id === b.id), false)
    assert.throws(() => reminder(), /开放或已冻结/)
  })
})
