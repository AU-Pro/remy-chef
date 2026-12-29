import {
  defaultCryoThresholds,
  filterCryoByLevel,
  type CryoLevel,
  type CryoNode,
  type CryoQuery,
  type CryoSpace,
  type CryoSuggestion,
  type CryoThresholds,
  type MergeSuggestion,
  type ReminderInput,
  type Stage,
} from "@remy/shared"
import { now, rows, run, withTransaction, type DB } from "../db"
import { taskSignals } from "./task-signals"
import {
  conflict, context, event, node, project, storedCardScheme, taskStageSql, type Context, type StoredCardScheme,
} from "./model"

const dayMs = 86_400_000
export const localScan = "local-cryo"
const reminderType = "cryo.reminder"
export const suggestionType = "cryo.merge_suggested"

export function getCryoThresholds(db: DB) {
  const record = db.prepare("SELECT value_json FROM app_settings WHERE key='cryoThresholds'").get()
  const thresholds: CryoThresholds = record
    ? JSON.parse(String(record.value_json))
    : defaultCryoThresholds
  return thresholds
}

function settings(db: DB) {
  const thresholds = getCryoThresholds(db)
  const scan = db.prepare("SELECT updated_at FROM app_settings WHERE key='cryoLastScan'").get()
  return { thresholds, lastScanAt: scan ? String(scan.updated_at) : null }
}

export function setCryoThresholds(db: DB, thresholds: CryoThresholds) {
  run(db, `INSERT INTO app_settings(key,value_json) VALUES('cryoThresholds',?)
    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`,
  JSON.stringify(thresholds))
  return thresholds
}

function levelFor(days: number, manual: boolean, thresholds: CryoThresholds): CryoLevel {
  if (days >= thresholds.freezeDried) return "freezeDried"
  if (manual || days >= thresholds.frozen) return "frozen"
  return days >= thresholds.chilled ? "chilled" : "dry"
}

type Entry = Omit<CryoNode, "level" | "days" | "reminder" | "attention" | "cardColor" | "cardWash"> & StoredCardScheme & {
  reminderJson: string | null
  stage: Stage | null
}

// Replaying a thaw restores its original cooling clock without erasing events.
export const lastThawSql = `(
  SELECT CASE type WHEN 'node.thawed' THEN occurred_at ELSE json_extract(payload_json,'$.thawedAt') END
  FROM activity_events WHERE node_id=n.id AND type IN ('node.thawed','node.thaw_restored')
  ORDER BY rowid DESC LIMIT 1
)`

function entries(db: DB, thresholds: CryoThresholds, projectId?: string | null, nodeId?: string) {
  const clock = Date.now()
  // Thawing restarts the cooling period without changing the date of actual work.
  const active = rows<Entry>(db, `
    SELECT n.id,n.title,n.node_kind,n.project_id,p.name AS project_name,n.status,n.cryo_override,n.last_progress_at,
      n.importance,n.urgency,n.mark_color,n.card_wash,n.icon,n.icon_color,n.target_version,${taskStageSql} AS stage,
      MAX(n.last_progress_at,COALESCE(${lastThawSql},n.last_progress_at)) AS cooling_since,
      (SELECT payload_json FROM activity_events WHERE node_id=n.id AND type=?
       ORDER BY occurred_at DESC,rowid DESC LIMIT 1) AS reminder_json
    FROM nodes n LEFT JOIN projects p ON p.id=n.project_id
    WHERE n.archived_at IS NULL AND p.archived_at IS NULL AND n.status IN ('open','snoozed')
      AND (? OR n.project_id IS ?) AND (? IS NULL OR n.id=?)
    ORDER BY cooling_since,n.id`,
  reminderType, Number(projectId === undefined), projectId ?? null, nodeId ?? null, nodeId ?? null)
  const signals = taskSignals(db, active, clock)
  return active.map(({ reminderJson, stage, markColor, cardWash, ...item }): CryoNode => {
    const days = Math.max(0, Math.floor((clock - Date.parse(item.coolingSince)) / dayMs))
    const level = levelFor(days, item.cryoOverride === "frozen", thresholds)
    const reminder = reminderJson && JSON.parse(reminderJson)
    const current = reminder?.coolingSince === item.coolingSince
      && (!reminder.automatic || days >= thresholds.frozen)
    return {
      ...item, days, level,
      ...storedCardScheme(markColor, cardWash),
      attention: signals.get(item.id)?.attention ?? null,
      reminder: current ? reminder.summary : null,
    }
  })
}

export function cryoNode(db: DB, id: string) {
  const item = entries(db, settings(db).thresholds, undefined, id)[0]
  if (item) return item
  node(db, id)
  return conflict("请先选择开放或已冻结的节点")
}

function openTopic(item: Pick<CryoNode, "status" | "nodeKind">) {
  return item.status === "open" && (item.nodeKind === "idea" || item.nodeKind === "proposal")
}

function suggestions(db: DB, items: CryoNode[], thresholds: CryoThresholds) {
  const topics = new Map(items.filter(openTopic).map((n) => [n.id, n]))
  const events = rows<{ id: string; payloadJson: string; source: string }>(
    db,
    "SELECT id,payload_json,source FROM activity_events WHERE type=? ORDER BY rowid DESC",
    suggestionType,
  )
  const groups = new Map<string, CryoSuggestion>()
  for (const { id, payloadJson, source } of events) {
    const { nodeIds, summary, group }: MergeSuggestion & { group: string } = JSON.parse(payloadJson)
    if (groups.has(group)) continue
    const first = topics.get(nodeIds[0])
    if (!first || !nodeIds.every((key) => topics.get(key)?.projectId === first.projectId)) continue
    if (source === localScan) {
      const candidates = nodeIds.map((key) => topics.get(key)!)
      if (!candidates.some((item) => item.days >= thresholds.frozen)
        || !candidates.every((item) => item.title.toLowerCase() === first.title.toLowerCase())) continue
    }
    groups.set(group, { id, nodeIds, summary, projectId: first.projectId })
  }
  return [...groups.values()]
}

export function listCryoNodes(db: DB, input: CryoQuery): CryoSpace {
  const { thresholds, lastScanAt } = settings(db)
  const nodes = entries(db, thresholds, input.projectId)
  return filterCryoByLevel({
    thresholds, lastScanAt, nodes,
    suggestions: suggestions(db, nodes, thresholds),
  }, input.level)
}

export function suggestMerge(c: Context, input: MergeSuggestion) {
  const sources = input.nodeIds.map((id) => node(c.db, id))
  const { projectId } = sources[0]
  if (projectId) project(c.db, projectId)
  if (!sources.every((item) => openTopic(item) && item.projectId === projectId))
    conflict("仅可建议合并同一工作空间内开放的议题和提案")
  const group = JSON.stringify([...input.nodeIds].sort())
  const prior = c.db.prepare(`SELECT id,payload_json FROM activity_events
    WHERE type=? AND json_extract(payload_json,'$.group')=? ORDER BY rowid DESC LIMIT 1`).get(suggestionType, group)
  if (prior) {
    const { nodeIds, summary }: MergeSuggestion = JSON.parse(String(prior.payload_json))
    if (c.actor.source === localScan || input.summary === summary)
      return { id: String(prior.id), nodeIds, summary, projectId }
  }
  const id = event(c, suggestionType, sources[0].id, { ...input, group })
  return { id, ...input, projectId }
}

export function recordReminder(c: Context, input: ReminderInput) {
  const item = cryoNode(c.db, input.nodeId)
  if (item.reminder === input.summary) return { ...input, created: false }
  event(c, reminderType, item.id, { summary: input.summary, coolingSince: item.coolingSince })
  return { ...input, created: true }
}

export function scanCryo(db: DB) {
  return withTransaction(db, () => {
    const c = context(db, { actorKind: "agent", actorId: "remy-cryo", source: localScan })
    const { thresholds } = settings(db)
    const active = entries(db, thresholds)
    let reminders = 0
    const groups = new Map<string, CryoNode[]>()
    for (const item of active) {
      if (item.days >= thresholds.frozen && !item.reminder) {
        event(c, reminderType, item.id, {
          automatic: true,
          summary: "已进入冷冻期，看看是否需要继续推进。",
          coolingSince: item.coolingSince,
        })
        reminders++
      }
      if (!openTopic(item)) continue
      const key = JSON.stringify([item.projectId, item.title.toLowerCase()])
      const group = groups.get(key) ?? []
      group.push(item)
      groups.set(key, group)
    }
    for (const group of groups.values()) {
      if (group.length > 1 && group.some((item) => item.days >= thresholds.frozen))
        suggestMerge(c, {
          nodeIds: group.map((item) => item.id),
          summary: "同一工作空间有同名议题或提案，建议核对后合并。",
        })
    }
    run(db, `INSERT INTO app_settings(key,value_json,updated_at) VALUES('cryoLastScan',?,?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`,
    JSON.stringify({ reminders }), now())
    return { reminders }
  })
}

export function startCryoScan(db: DB) {
  function scan() {
    try {
      scanCryo(db)
    } catch (error) {
      console.error("冷冻巡检失败，将在下次巡检重试", error)
    }
  }
  scan()
  const timer = setInterval(scan, 60 * 60 * 1000)
  timer.unref()
  return () => clearInterval(timer)
}
