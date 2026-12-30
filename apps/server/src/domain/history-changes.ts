import type { DB } from "../db"

// Only local, reversible fields. A created node stays in the database with its
// original content, stream and audit trail, even when the creation is undone.
const fields = {
  nodes: [
    "id", "project_id", "node_kind", "created_at", "body_revision", "target_version",
    "x", "y", "canvas_frame_id", "layout_revision", "importance", "urgency",
    "mark_color", "card_wash", "border_width", "border_color", "icon", "icon_color",
    "status", "cryo_override", "last_progress_at", "archived_at", "archive_source", "archive_order",
    "board_column_id", "board_position", "global_board_column_id", "global_board_position",
  ],
  canvas_frames: [
    "id", "project_id", "title", "x", "y", "width", "height", "style_variant",
    "z_index", "sort_key", "layout_revision", "created_at",
  ],
  canvas_images: [
    "id", "project_id", "media_id", "x", "y", "layout_revision", "archived_at", "created_at",
  ],
  node_images: ["id", "node_id", "image_id", "position"],
  board_dividers: ["id", "project_id", "column_id", "after_task_id"],
  board_columns: [
    "id", "scope", "project_id", "name", "subtitle", "column_type", "color_token",
    "bound_stages_json", "position", "updated_by", "created_at",
  ],
  node_edges: [
    "id", "source_node_id", "target_node_id", "source_side", "target_side", "relation", "is_visual_only",
    "activity_event_id", "created_at",
  ],
  task_work_streams: [
    "id", "task_node_id", "stage", "stage_revision", "round_no", "handoff_ready_at",
  ],
}

type Table = keyof typeof fields
type Cell = string | number | null
type Row = Record<string, Cell> & { id: string }
export type Change = {
  table: Table
  id: string
  before: Row | null
  after: Row | null
  keys: string[]
}

const metadata = new Set(["layout_revision", "stage_revision", "updated_by"])

// The connection is synchronous. Capture only the first old and last new
// values in this command, including the intermediate writes made by compact().
function install(db: DB) {
  let pending: Map<string, Change> | undefined
  db.function("remy_capture", { varargs: true }, (name, operation, ...values) => {
    if (!pending) return null
    const table = name as Table
    const columns = fields[table]
    const id = String(values[0])
    const key = table + ":" + id
    const row = (offset: number) => Object.fromEntries(
      columns.map((column, index) => [column, values[offset + index]]),
    ) as Row
    let change = pending.get(key)
    if (!change) {
      change = { table, id, before: operation === "INSERT" ? null : row(0), after: null, keys: [] }
      pending.set(key, change)
    }
    change.after = operation === "DELETE" ? null : row(operation === "UPDATE" ? columns.length : 0)
    return null
  })
  for (const [table, columns] of Object.entries(fields)) {
    const old = columns.map((key) => "OLD." + key)
    const next = columns.map((key) => "NEW." + key)
    const changed = columns.map((key) => `OLD.${key} IS NOT NEW.${key}`).join(" OR ")
    const trigger = (operation: string, values: string[], when = "") =>
      db.exec(`CREATE TEMP TRIGGER remy_${table}_${operation} AFTER ${operation} ON main.${table}
        ${when} BEGIN SELECT remy_capture('${table}','${operation}',${values.join(",")}); END`)
    if (table !== "task_work_streams") trigger("INSERT", next)
    if (!["node_edges", "node_images", "board_dividers"].includes(table))
      trigger("UPDATE", [...old, ...next], "WHEN " + changed)
    if (table !== "nodes" && table !== "task_work_streams") trigger("DELETE", old)
  }

  return (write: () => unknown) => {
    pending = new Map()
    try {
      const result = write()
      const changes: Change[] = []
      const revisions = new Map<string, number>()
      for (const change of pending.values()) {
        const { before, after } = change
        if (before && after) {
          change.keys = fields[change.table].filter((key) =>
            !metadata.has(key) && before[key] !== after[key])
          if (!change.keys.length) {
            // Layout batches may contain stationary items. Their revision still
            // advanced, but the batch must not insert an empty history step.
            if (before.layout_revision !== after.layout_revision)
              revisions.set(`${change.table}:${change.id}:${before.layout_revision}`, Number(after.layout_revision))
            continue
          }
          // Keep only the delta and the identifiers needed by dependency checks.
          const keep = new Set([
            "id", "project_id", "node_kind", "layout_revision", "canvas_frame_id", "board_column_id", "global_board_column_id",
            "task_node_id", "round_no", "stage_revision", ...change.keys,
          ])
          for (const key of fields[change.table]) {
            if (keep.has(key)) continue
            delete before[key]
            delete after[key]
          }
        }
        if (!before && !after) continue
        // SQLite captures cascaded divider deletions before the deleted column.
        // Undo must insert the column first.
        if (change.table === "board_columns" && !after) changes.unshift(change)
        else changes.push(change)
      }
      return { result, changes, revisions }
    } finally {
      pending = undefined
    }
  }
}

const captures = new WeakMap<DB, ReturnType<typeof install>>()
export function captureFor(db: DB) {
  let capture = captures.get(db)
  if (!capture) {
    capture = install(db)
    captures.set(db, capture)
  }
  return capture
}
