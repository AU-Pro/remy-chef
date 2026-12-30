import { createHash, randomUUID } from "node:crypto"
import type { Stage } from "@remy/shared"
import { now, patch, run, withTransaction, type DB, type Value } from "../db"
import { lastThawSql } from "./cryo"
import { captureFor, type Change } from "./history-changes"
import { conflict, event, inActiveProject, type Context } from "./model"
import { writeHistory } from "./stages"

export type Operation = { label: string; taskId?: string; thaw?: string[] }
type Thaw = { id: string; before: string | null; after: string | null }
type Placement = { id: string; archived_at: string | null; board_column_id: string; global_board_column_id: string }
type Effects = { changes: Change[]; thaws: Thaw[]; taskId?: string; displaced?: Placement[] }
type Step = Effects & { id: string; label: string; expected: string; bytes: number; archivedAt?: string }
type Stack = { undo: Step[]; redo: Step[] }
type Direction = keyof Stack
type Side = "before" | "after"

function thawTimes(db: DB, ids: string[]) {
  return db.prepare(`SELECT n.id,${lastThawSql} AS time FROM nodes n
    WHERE n.id IN (SELECT value FROM json_each(?)) ORDER BY n.id`).all(JSON.stringify(ids)) as
    { id: string; time: string | null }[]
}

const positions = ["board_column_id", "board_position", "global_board_column_id", "global_board_position"]
const layout = ["x", "y", "width", "height", "canvas_frame_id"]
const touchesLayout = (change: Change) => change.keys.some((key) => layout.includes(key))

// Check both what we would overwrite and what the command depended on. In
// particular, matching the moved rows alone cannot rule out an extra card
// occupying the old slot or a new member being detached by ON DELETE SET NULL.
function fingerprint(db: DB, effects: Effects) {
  const hash = createHash("sha256")
  hash.update(JSON.stringify(projectArchives(db, effects)))
  const include = (sql: string, ...args: Value[]) =>
    hash.update(JSON.stringify(db.prepare(sql).all(...args)))
  const lanes = new Set<Value>()
  const workflows = new Set<Value>()
  const relations = new Set<Value>()
  const templates = new Set<Value>()
  const frames = new Set<Value>()
  if (effects.taskId) workflows.add(effects.taskId)
  for (const { id } of effects.thaws) workflows.add(id)
  if (effects.thaws.length)
    hash.update(JSON.stringify(thawTimes(db, effects.thaws.map((item) => item.id))))
  if (effects.displaced)
    include(`SELECT id,archived_at,board_column_id,board_position,global_board_column_id,global_board_position
      FROM nodes WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`,
    JSON.stringify(effects.displaced.map((item) => item.id)))

  for (const change of effects.changes) {
    const { table, id, before, after, keys } = change
    const row = (before ?? after)!
    // Creation/deletion concerns the entire object. Ordinary edits only
    // depend on the changed fields, so e.g. autosave and layout can coexist.
    const guard = new Set(!before || !after ? Object.keys(row) : ["id", ...keys])
    if (table === "nodes" || table === "canvas_frames" || table === "canvas_images" || table === "board_columns") {
      guard.add("project_id")
      guard.add("created_at")
    }
    if (table === "nodes") {
      guard.add("node_kind")
      guard.add("archived_at")
      if (!before || keys.includes("archived_at")) {
        relations.add(id)
        workflows.add(id)
      }
      if (keys.includes("status") || keys.includes("cryo_override")) workflows.add(id)
      if (row.node_kind === "task" && (!before || keys.includes("archived_at") ||
        keys.some((key) => positions.includes(key)))) {
        for (const item of [before, after]) {
          if (!item) continue
          lanes.add(item.board_column_id)
          lanes.add(item.global_board_column_id)
        }
      }
      if (touchesLayout(change) || keys.includes("archived_at")) {
        guard.add("canvas_frame_id")
        if (before?.canvas_frame_id) frames.add(before.canvas_frame_id)
        if (after?.canvas_frame_id) frames.add(after.canvas_frame_id)
      }
    }
    if (table === "canvas_frames" && (!before || !after || touchesLayout(change)))
      include("SELECT id,archived_at,x,y FROM nodes WHERE canvas_frame_id=? ORDER BY id", id)
    if (table === "canvas_images") {
      guard.add("archived_at")
      guard.add("media_id")
      if (!before || keys.includes("archived_at"))
        include("SELECT node_id FROM node_images WHERE image_id=? ORDER BY node_id", id)
    }
    if (table === "node_images")
      include("SELECT id,project_id,media_id,archived_at FROM canvas_images WHERE id=?", row.image_id)
    if (table === "board_dividers") {
      include("SELECT id,project_id,node_kind,archived_at FROM nodes WHERE id=?", row.after_task_id)
      include("SELECT id,project_id FROM board_columns WHERE id=?", row.column_id)
      include("SELECT id FROM board_dividers WHERE column_id=? AND after_task_id=?", row.column_id, row.after_task_id)
    }
    if (table === "task_work_streams") workflows.add(row.task_node_id)
    if (table === "node_edges") {
      include(`SELECT id,project_id,archived_at,node_kind${row.is_visual_only ? "" : ",status"}
        FROM nodes WHERE id IN (?,?) ORDER BY id`, row.source_node_id, row.target_node_id)
      include("SELECT id FROM node_edges WHERE source_node_id=? AND target_node_id=? AND relation=?",
        row.source_node_id, row.target_node_id, row.relation)
    }
    if (table === "board_columns" && (!before || !after || keys.includes("position"))) {
      templates.add(row.project_id)
      if (!before || !after) {
        lanes.add(id)
        include("SELECT id,project_id,after_task_id FROM board_dividers WHERE column_id=? ORDER BY id", id)
      }
    }
    // Revisions are checked separately and never written backwards.
    guard.delete("layout_revision")
    guard.delete("stage_revision")
    guard.delete("updated_by")
    include(`SELECT ${[...guard].join(",")} FROM ${table} WHERE id=?`, id)
  }
  if (frames.size)
    include(`SELECT id,project_id,created_at,x,y,width,height FROM canvas_frames
      WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`, JSON.stringify([...frames]))
  for (const projectId of templates)
    include("SELECT id,position FROM board_columns WHERE project_id IS ? ORDER BY id", projectId)
  if (lanes.size) {
    const ids = JSON.stringify([...lanes])
    include(`SELECT id,project_id,bound_stages_json FROM board_columns
      WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`, ids)
    for (const track of ["board", "global_board"])
      include(`SELECT id,${track}_column_id,${track}_position FROM nodes
        WHERE archived_at IS NULL AND ${track}_column_id IN (SELECT value FROM json_each(?)) ORDER BY id`, ids)
  }
  if (relations.size) {
    include(`SELECT id,after_task_id,column_id FROM board_dividers
      WHERE after_task_id IN (SELECT value FROM json_each(?)) ORDER BY id`, JSON.stringify([...relations]))
    // An archived child cannot reappear under a requirement completed since.
    include(`WITH touched AS (SELECT value FROM json_each(?))
      SELECT e.id,e.source_node_id,e.target_node_id,
        p.node_kind AS source_kind,p.status AS source_status,p.archived_at AS source_archived_at,
        t.node_kind AS target_kind,t.status AS target_status,t.archived_at AS target_archived_at
      FROM node_edges e JOIN nodes p ON p.id=e.source_node_id JOIN nodes t ON t.id=e.target_node_id
      WHERE e.source_node_id IN touched OR e.target_node_id IN touched ORDER BY e.id`,
    JSON.stringify([...relations]))
  }
  if (workflows.size) {
    const ids = JSON.stringify([...workflows])
    include(`SELECT n.id,n.archived_at,n.status,n.cryo_override,n.last_progress_at,
        s.id AS stream,s.stage,s.round_no,s.handoff_ready_at,s.cancelled_at,
        l.id AS link,l.t3_thread_id,l.latest_run_id,l.detached_at,l.awaiting_report,l.is_stage_writer,l.sync_state,
        (SELECT id FROM activity_events WHERE stream_id=s.id AND type='t3.send' ORDER BY rowid DESC LIMIT 1) AS sent,
        (SELECT id FROM activity_events WHERE stream_id=s.id AND type='t3.retry' ORDER BY rowid DESC LIMIT 1) AS retried
      FROM nodes n LEFT JOIN task_work_streams s ON s.task_node_id=n.id
      LEFT JOIN t3_thread_links l ON l.stream_id=s.id
      WHERE n.id IN (SELECT value FROM json_each(?)) ORDER BY n.id,s.id,l.id`, ids)
  }
  return hash.digest("hex")
}

const changed = () => conflict("相关内容或关联已变化，无法撤销或重做，请刷新后核对")

// Removing a global lane also moves hidden cards to keep their column references
// valid. Undo can replay that move, but not an edit made before the project was deleted.
function projectArchives(db: DB, step: Effects) {
  const projects = new Set<Value>()
  const nodes = new Set<Value>(step.thaws.map((item) => item.id))
  for (const item of step.displaced ?? []) nodes.add(item.id)
  for (const change of step.changes) {
    const row = (change.before ?? change.after)!
    if (row.project_id) projects.add(row.project_id)
    if (change.table === "task_work_streams") nodes.add(row.task_node_id)
    if (change.table === "node_edges") nodes.add(row.source_node_id)
  }
  return db.prepare(`SELECT id,archived_at FROM projects WHERE archived_at IS NOT NULL AND id IN (
    SELECT value FROM json_each(?) UNION SELECT project_id FROM nodes WHERE id IN (SELECT value FROM json_each(?))
  ) ORDER BY id`).all(JSON.stringify([...projects]), JSON.stringify([...nodes]))
}

function revisionKey(change: Change) {
  if (change.table === "task_work_streams") return "stage_revision"
  if (change.table === "canvas_images") return "layout_revision"
  if (touchesLayout(change) || (change.table === "canvas_frames" && (!change.before || !change.after)))
    return "layout_revision"
}

// Even archived tasks need two valid columns. Only move tasks whose creation
// this stack just undid, and only for the time their own column is absent.
function displaceTasks(db: DB, column: NonNullable<Change["after"]>, redo: Step[]) {
  const tasks = db.prepare(`SELECT id,archived_at,board_column_id,global_board_column_id,
    ${inActiveProject("nodes")} AS visible FROM nodes WHERE board_column_id=? OR global_board_column_id=?`
  ).all(column.id, column.id) as (Placement & { visible: number })[]
  if (!tasks.length) return
  const undone = new Map<string, string>()
  for (const step of redo) {
    if (!step.archivedAt) continue
    for (const change of step.changes)
      if (change.table === "nodes" && !change.before) undone.set(change.id, step.archivedAt)
  }
  if (tasks.some((task) => !task.visible || undone.get(task.id) !== task.archived_at)) changed()
  const fallback = db.prepare(`SELECT id FROM board_columns
    WHERE project_id IS ? AND id<>? ORDER BY position,id LIMIT 1`).get(column.project_id, column.id)
  if (!fallback) return changed()
  for (const task of tasks) {
    patch(db, "nodes", task.id, {
      board_column_id: task.board_column_id === column.id ? fallback.id : undefined,
      global_board_column_id: task.global_board_column_id === column.id ? fallback.id : undefined,
    })
  }
  return tasks
}

function apply(c: Context, step: Step, direction: Direction, redo: Step[]) {
  const { db } = c
  const source: Side = direction === "undo" ? "after" : "before"
  const target: Side = direction === "undo" ? "before" : "after"
  if (fingerprint(db, step) !== step.expected) changed()
  const clock = now()
  const summary = (direction === "undo" ? "撤销" : "重做") + step.label
  const revisions = new Map<string, number>()
  let archivedAt: string | undefined
  let displaced: Placement[] | undefined

  // Restore parent rows before memberships and remove them only afterwards.
  for (const change of step.changes) {
    const { id, table } = change
    const from = change[source], to = change[target]
    const revision = revisionKey(change)
    if (revision && from) {
      const current = db.prepare(`SELECT ${revision} AS rev FROM ${table} WHERE id=?`).get(id)
      if (current?.rev !== from[revision]) changed()
    }
    if (revision && to)
      revisions.set(`${table}:${id}:${to[revision]}`, Number((from ?? to)[revision]) + 1)
    if (from || !to || table === "nodes") continue
    const row = { ...to }
    if (revision === "layout_revision") row.layout_revision = Number(to.layout_revision) + 1
    const columns = Object.keys(row)
    run(db, `INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
      ...Object.values(row))
  }

  for (const { id, board_column_id, global_board_column_id } of step.displaced ?? [])
    patch(db, "nodes", id, { board_column_id, global_board_column_id })
  for (const change of step.changes) {
    const { id, table, keys } = change
    const from = change[source], to = change[target]
    if (table === "nodes" && !change.before) {
      if (!to && change.after!.node_kind === "task") archivedAt = clock
      patch(db, table, id, {
        archived_at: to ? null : clock,
        archive_source: to ? null : "undo_create",
        archive_order: null,
        updated_at: clock,
      })
      event(c, to ? "node.restored" : "node.archived", id, { summary })
      continue
    }
    if (!from || !to) continue
    const update: Record<string, Value> = { updated_at: clock }
    for (const key of keys) update[key] = to[key]
    const revision = revisionKey(change)
    if (revision) update[revision] = Number(from[revision]) + 1
    if (table === "board_columns") update.updated_by = "human"
    patch(db, table, id, update)
    if (table === "task_work_streams") {
      writeHistory(c, {
        id: String(to.task_node_id), streamId: id, stage: to.stage as Stage,
        stageRevision: Number(update.stage_revision), roundNo: Number(to.round_no),
      }, from.stage as Stage, "entered", summary)
    }
    if (table === "nodes" && keys.includes("archived_at"))
      event(c, to.archived_at ? "node.archived" : "node.restored", id, { summary })
  }
  for (const change of step.changes) {
    if (change[target] || change.table === "nodes") continue
    if (change.table === "board_columns" && direction === "undo")
      displaced = displaceTasks(db, change.after!, redo)
    run(db, `DELETE FROM ${change.table} WHERE id=?`, change.id)
  }
  for (const thaw of step.thaws)
    event(c, "node.thaw_restored", thaw.id, { thawedAt: thaw[target], summary })
  const next = { ...step, archivedAt, displaced }
  next.expected = fingerprint(db, next)
  return { next, revisions }
}

// A→B and B→C share B's revision. Returning to B creates a new revision,
// which must replace precisely that version on both sides of the cursor.
function rebase(stack: Stack, revisions: Map<string, number>) {
  if (!revisions.size) return
  for (const step of [...stack.undo, ...stack.redo]) {
    for (const change of step.changes) {
      const revision = revisionKey(change)
      if (!revision) continue
      for (const row of [change.before, change.after]) {
        if (!row) continue
        const next = revisions.get(`${change.table}:${change.id}:${row[revision]}`)
        if (next) row[revision] = next
      }
    }
  }
}

const limit = 100
const maxBytes = 16 * 1024 * 1024
const maxScopes = 64

export function createHistory(c: Context) {
  const stacks = new Map<string, Stack>()
  // A page may survive a server restart. Keep its new responses newer than
  // the previous process's, including several commits in one millisecond.
  let sequence = Date.now() * 1000
  const top = (step?: Step) => step ? { id: step.id, label: step.label } : null

  function state(key: string, stack: Stack) {
    const undo = top(stack.undo.at(-1)), redo = top(stack.redo.at(-1))
    stacks.delete(key)
    if (undo || redo) stacks.set(key, stack)
    return encodeURIComponent(JSON.stringify({ undo, redo, sequence: ++sequence }))
  }

  function record(key: string, operation: Operation, write: () => unknown) {
    const db = c.db
    const capture = captureFor(db)
    const { result, step, revisions } = withTransaction(db, () => {
      const prior = operation.thaw ? thawTimes(db, operation.thaw) : []
      const { result, changes, revisions } = capture(write)
      const thaws = operation.thaw ? thawTimes(db, operation.thaw).map(({ id, time }, i) =>
        ({ id, before: prior[i].time, after: time })).filter((item) => item.before !== item.after) : []
      if (!changes.length && !thaws.length) return { result, revisions }
      const effects = { changes, thaws, taskId: operation.taskId }
      const step: Step = {
        ...effects, id: randomUUID(), label: operation.label,
        expected: fingerprint(db, effects), bytes: Buffer.byteLength(JSON.stringify(effects)),
      }
      return { result, step, revisions }
    })
    const stack = stacks.get(key) ?? { undo: [], redo: [] }
    rebase(stack, revisions)
    if (step) {
      stack.redo.length = 0
      stack.undo.push(step)
      if (stack.undo.length > limit) stack.undo.shift()
      // Discard the least recently used ranges first, then the oldest edits.
      stacks.delete(key)
      let bytes = 0
      for (const group of [...stacks.values(), stack])
        for (const edit of [...group.undo, ...group.redo]) bytes += edit.bytes
      for (const [other, group] of stacks) {
        if (stacks.size < maxScopes && bytes <= maxBytes) break
        stacks.delete(other)
        for (const edit of [...group.undo, ...group.redo]) bytes -= edit.bytes
      }
      while (bytes > maxBytes) bytes -= stack.undo.shift()!.bytes
    }
    return { result, header: state(key, stack) }
  }

  function replay(key: string, direction: Direction, id: string) {
    const stack = stacks.get(key)
    const step = stack?.[direction].at(-1)
    if (!stack || !step || step.id !== id)
      return conflict("操作记录已过期或顺序已变化，请核对当前工作区")
    const result = withTransaction(c.db, () => {
      try {
        return apply(c, step, direction, stack.redo)
      } catch (error) {
        // A reference added since capture can also be enforced by a UNIQUE or FK constraint.
        if (error instanceof Error && "errcode" in error && [787, 1555, 1811, 2067].includes(Number(error.errcode)))
          changed()
        throw error
      }
    })
    rebase(stack, result.revisions)
    stack[direction].pop()
    stack[direction === "undo" ? "redo" : "undo"].push(result.next)
    return { label: step.label, header: state(key, stack) }
  }

  return { record, replay, clear: () => stacks.clear() }
}
