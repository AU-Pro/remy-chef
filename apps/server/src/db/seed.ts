import { type SQLOutputValue } from "node:sqlite"
import * as S from "@remy/shared"
import { openDatabase, withTransaction, run, type DB } from "./index"
import { columns, context, node } from "../domain/model"
import { createDraft } from "../domain/drafts"
import { createFrame, saveProject } from "../domain/layout"
import { createNode, derive, merge } from "../domain/nodes"
import { transition } from "../domain/stages"
import { compact, custom, matching } from "../domain/placement"

const tables = [
  "projects",
  "board_columns",
  "canvas_frames",
  "nodes",
  "task_work_streams",
  "t3_thread_links",
  "activity_events",
  "stage_history",
  "node_edges",
  "md_drafts",
] as const
type Table = (typeof tables)[number]
type Row = Record<string, SQLOutputValue> & { id: string }
type Entry = { table: Table; row: Row }
function fixture() {
  const db = openDatabase(":memory:")
  const c = context(db, {
      actorKind: "human",
      actorId: "local",
      source: "seed",
    }),
    counters = new Map<string, number>()
  c.newId = (kind) => {
    const n = (counters.get(kind) ?? 0) + 1
    counters.set(kind, n)
    return "seed_" + kind + "_" + n
  }
  const ugc = saveProject(c, { name: "UGC 写作助手", kind: "code" })
  const koc = saveProject(c, { name: "KOC 稿件质检", kind: "workstream" })
  const make = (
    pid: string | null,
    kind: S.NodeKind,
    title: string,
    body: string,
    x: number,
    y: number,
  ) =>
    createNode(c, { projectId: pid, nodeKind: kind, title, bodyMd: body, x, y })
  const group = createFrame(c, {
    projectId: ugc.id,
    title: "选题与提案",
    x: 24,
    y: 40,
    width: 580,
    height: 470,
    styleVariant: "default",
  })
  const execution = createFrame(c, {
    projectId: ugc.id,
    title: "本周执行",
    x: 660,
    y: 40,
    width: 640,
    height: 532,
    styleVariant: "ghost",
  })
  const a = make(
    ugc.id,
    "proposal",
    "从读者评论里找选题",
    "优先整理反复出现的问题，保留原话和上下文。",
    64,
    120,
  )
  const b = make(
    ugc.id,
    "proposal",
    "给选题补一份写作提纲",
    "把读者问题拆成开场、证据和结论。",
    340,
    120,
  )
  const src1 = make(
    ugc.id,
    "proposal",
    "整理高频开场",
    "将上月高互动稿件的前三句话归类。",
    64,
    330,
  )
  const src2 = make(
    ugc.id,
    "proposal",
    "统一案例引用格式",
    "每个案例需要标记出处和使用条件。",
    340,
    330,
  )
  for (const n of [a, b, src1, src2])
    run(db, "UPDATE nodes SET canvas_frame_id=? WHERE id=?", group.id, n.id)
  const req = merge(c, {
    sourceIds: [src1.id, src2.id],
    title: "建立可复用的稿件结构",
  })
  run(db, "UPDATE nodes SET x=700,y=225 WHERE id=?", req.id)
  const one = derive(
    c,
    req.id,
    { title: "整理三种开场样例", bodyMd: "- [x] 选取原稿\n- [ ] 标注适用读者" },
    true,
  )
  const two = derive(
    c,
    req.id,
    { title: "核对案例引用清单", bodyMd: "逐项检查引用链接、作者和原文。" },
    true,
  )
  run(db, "UPDATE nodes SET y=395 WHERE id=?", two.id)
  for (const n of [req, one, two])
    run(
      db,
      "UPDATE nodes SET canvas_frame_id=? WHERE id=?",
      execution.id,
      n.id,
    )
  const advance = (id: string, count: number) => {
    for (let i = 0; i < count; i++) {
      const n = node(db, id)
      transition(c, n.streamId!, {
        action: "advance",
        expectedStageRevision: n.stageRevision!,
      })
    }
  }
  advance(one.id, 6)
  transition(c, one.streamId!, {
    action: "return",
    expectedStageRevision: 7,
    reason: "第二个开场缺少读者场景，请补上一个真实例子。",
  })
  advance(one.id, 2)
  advance(two.id, 6)
  const audit = make(
    koc.id,
    "task",
    "复核新品试用稿的功效表述",
    "逐条对照品牌 brief，标出缺少出处的功效描述。",
    100,
    190,
  )
  advance(audit.id, 2)
  make(
    koc.id,
    "proposal",
    "把高频退稿原因整理成检查表",
    "从最近十份反馈中提炼交稿前能自查的项目。",
    420,
    190,
  )
  make(
    null,
    "idea",
    "下次复盘想讨论什么？",
    "先记下本周阻塞最久的一件事。",
    120,
    150,
  )
  make(
    null,
    "task",
    "准备周五复盘提纲",
    "回顾本周的三个决定，记录一个待验证的问题。",
    445,
    150,
  )
  createDraft(c, {
    title: "下周选题脑暴 · 读者痛点",
    projectId: ugc.id,
    bodyMd: `# 下周选题脑暴

从最近的评论里挑三个反复出现的问题，下周先各试写一篇短稿。

## 新手最怕的第一句话

收集三条读者原话，试试用具体场景开头。

## 引用案例要不要标出处

- [ ] 把案例原文和出处放到一起
- [ ] 标出引用时需要交代的背景

## 长稿拆成系列

挑一篇信息较多的旧稿，按读者能单独用上的问题拆分。`,
  })
  const entries = tables.flatMap((table) =>
    (db.prepare("SELECT * FROM " + table).all() as Row[])
      .filter((r) => r.id.startsWith("seed_"))
      .map((row) => ({ table, row })),
  )
  db.close()
  return {
    entries,
    known: new Set(entries.map((e) => key(e.table, e.row.id))),
    stages: new Map(
      entries
        .filter((e) => e.table === "task_work_streams")
        .map(({ row }) => [row.task_node_id, row.stage as S.Stage]),
    ),
  }
}
let manifest: ReturnType<typeof fixture> | undefined
function getManifest() {
  return (manifest ??= fixture())
}
const key = (table: string, id: SQLOutputValue) => table + "/" + id
function inspect(db: DB) {
  const { entries, known } = getManifest()
  const present: Entry[] = [],
    dependencies = new Map<string, Set<string>>(),
    keep = new Set<string>()
  function link(child: string, parent: string) {
    if (!known.has(parent)) return
    if (!known.has(child)) {
      keep.add(parent)
      return
    }
    const set = dependencies.get(child) ?? new Set<string>()
    set.add(parent)
    dependencies.set(child, set)
  }
  for (const table of tables) {
    const fks = db.prepare("PRAGMA foreign_key_list(" + table + ")").all()
    for (const row of db.prepare("SELECT * FROM " + table).all() as Row[]) {
      const child = key(table, row.id)
      if (known.has(child)) {
        present.push({ table, row })
        if (
          table === "md_drafts" &&
          (Number(row.revision) > 1 || row.status !== "active")
        )
          keep.add(child)
      }
      for (const fk of fks) {
        const value = row[String(fk.from)]
        if (value !== null) link(child, key(String(fk.table), value))
      }
      // Keeping a Task also keeps its main stream, stage history and their evidence.
      if (table === "task_work_streams" && row.kind === "main")
        link(key("nodes", row.task_node_id), child)
      if (table === "stage_history")
        link(key("task_work_streams", row.stream_id), child)
      if (table === "node_edges" && row.is_visual_only === 0) {
        // Preserve the lineage of a retained child. A merged source also needs its requirement.
        link(key("nodes", row.target_node_id), child)
        if (row.relation === "merge")
          link(key("nodes", row.source_node_id), child)
      }
    }
  }
  function retainDependencies(ids: Set<string>) {
    for (const id of ids)
      for (const parent of dependencies.get(id) ?? []) ids.add(parent)
  }
  retainDependencies(keep)
  const clearable = present.filter((e) => !keep.has(key(e.table, e.row.id)))
  // A frozen requirement keeps its existing children. All closed requirements
  // reject new derivations, including reattaching a missing fixture child.
  const closed = new Set(
    present
      .filter(
        ({ table, row }) =>
          table === "nodes" &&
          row.node_kind === "requirement" &&
          (row.status === "snoozed" ||
            row.status === "completed" ||
            row.archived_at !== null),
      )
      .map(({ row }) => row.id),
  )
  const attached = new Set(
    present
      .filter(
        ({ table, row }) =>
          table === "node_edges" &&
          row.relation === "derive" &&
          closed.has(String(row.source_node_id)),
      )
      .map(({ row }) => row.id),
  )
  for (const id of closed) keep.add(key("nodes", id))
  for (const id of attached) keep.add(key("node_edges", id))
  retainDependencies(keep)
  const removable = present.filter((e) => !keep.has(key(e.table, e.row.id)))
  const missingEdges = entries.filter(
    ({ table, row }) =>
      table === "node_edges" &&
      row.relation === "derive" &&
      closed.has(String(row.source_node_id)) &&
      !attached.has(row.id),
  )
  const skipTasks = new Set(missingEdges.map(({ row }) => row.target_node_id))
  const skipStreams = new Set(
    entries
      .filter(
        (e) =>
          e.table === "task_work_streams" && skipTasks.has(e.row.task_node_id),
      )
      .map((e) => e.row.id),
  )
  const skipEvents = new Set(
    missingEdges.map(({ row }) => row.activity_event_id),
  )
  const loadable = entries.filter(
    ({ table, row }) =>
      !keep.has(key(table, row.id)) &&
      !(table === "nodes" && skipTasks.has(row.id)) &&
      !skipTasks.has(row.task_node_id) &&
      !skipTasks.has(row.node_id) &&
      !skipTasks.has(row.target_node_id) &&
      !skipStreams.has(String(row.stream_id)) &&
      !(table === "activity_events" && skipEvents.has(row.id)),
  )
  const retained = present.length - removable.length
  return {
    clearable,
    removable,
    loadable,
    preview: {
      clear: {
        removed: clearable.length,
        retained: present.length - clearable.length,
        loaded: 0,
      },
      reload: { removed: removable.length, retained, loaded: loadable.length },
    },
  }
}
export function preview(db: DB) {
  return inspect(db).preview
}
export function applySeed(db: DB, op: "clear" | "reload") {
  const { preview, clearable, removable, loadable } = inspect(db)
  for (const { table, row } of (op === "clear"
    ? clearable
    : removable
  ).reverse())
    run(db, "DELETE FROM " + table + " WHERE id=?", row.id)
  if (op === "reload")
    for (const entry of loadable) {
      const { table } = entry
      const row = { ...entry.row }
      if (table === "nodes" && row.node_kind === "task") {
        const stage = getManifest().stages.get(row.id)!,
          pid = row.project_id as string | null
        row.global_board_column_id = matching(
          columns(db, null),
          stage,
          String(row.global_board_column_id),
        )
        row.board_column_id = custom(db, pid)
          ? matching(columns(db, pid), stage)
          : row.global_board_column_id
      }
      const cols = Object.keys(row)
      run(
        db,
        "INSERT INTO " +
          table +
          "(" +
          cols.join(",") +
          ") VALUES(" +
          cols.map(() => "?").join(",") +
          ")",
        ...Object.values(row),
      )
    }
  compact(db)
  return preview[op]
}
export function initializeSeed(db: DB) {
  withTransaction(db, () => {
    if (db.prepare("SELECT 1 FROM app_settings WHERE key='seeded'").get())
      return
    applySeed(db, "reload")
    run(db, "INSERT INTO app_settings(key,value_json) VALUES('seeded','true')")
  })
}
