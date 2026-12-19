import { createHash } from "node:crypto"
import { statSync } from "node:fs"
import { isAbsolute } from "node:path"
import {
  DEFAULT_T3_ENGINE, kindNames, stageNames,
  type ExecutionStream, type HandoffPreview, type HandoffSection, type T3Link, type WorkNode,
} from "@remy/shared"
import { rows, type DB } from "../db"
import { conflict, invalid, node, project, storedEngine, taskStageSql } from "./model"
import { getStream } from "./stages"
import { runStatus, t3Status } from "./t3-status"

export type Binding = Omit<T3Link, "status" | "pullRequests"> & { awaitingReport: number }

export function binding(db: DB, streamId: string) {
  const row = rows<Omit<Binding, "dispatchEngine"> & { dispatchEngineJson: string | null }>(
    db,
    "SELECT * FROM t3_thread_links WHERE stream_id=? AND detached_at IS NULL AND is_stage_writer=1",
    streamId,
  )[0]
  if (!row) return row
  const { dispatchEngineJson, ...link } = row
  return { ...link, dispatchEngine: storedEngine(dispatchEngineJson) }
}

type Source = Pick<WorkNode, "id" | "nodeKind" | "title" | "bodyMd" | "targetVersion" | "bodyRevision"> & {
  relation: "derive" | "merge" | "split"
}

function excerpt(value: string, limit: number) {
  return value.length > limit ? value.slice(0, limit) + "…（节选）" : value
}

function versionLabel(item: Pick<WorkNode, "targetVersion">) {
  return item.targetVersion?.trim() ? " · 目标版本 " + item.targetVersion.trim() : ""
}

function appendRelatedContext(db: DB, task: WorkNode, sections: HandoffSection[]) {
  // Follow incoming workflow edges only. A reference or a sibling must never
  // pull its own upstream graph, draft or other project into the handoff.
  const upstream = rows<Source>(db, `
    WITH RECURSIVE lineage(id,relation) AS (
      SELECT ?,NULL
      UNION
      SELECT n.id,e.relation FROM lineage l JOIN node_edges e ON e.target_node_id=l.id
      JOIN nodes n ON n.id=e.source_node_id
      WHERE e.is_visual_only=0 AND n.project_id IS ? AND n.archived_at IS NULL
        AND n.node_kind IN ('requirement','proposal','idea')
    )
    SELECT n.id,n.node_kind,n.title,n.body_md,n.target_version,n.body_revision,l.relation
    FROM lineage l JOIN nodes n ON n.id=l.id WHERE l.relation IS NOT NULL
    ORDER BY CASE l.relation WHEN 'derive' THEN 0 WHEN 'merge' THEN 1 ELSE 2 END,n.rowid`,
    task.id, task.projectId)
  const parent = upstream.find((source) => source.relation === "derive")
  const requirement = parent?.nodeKind === "requirement" ? parent : null
  const requirementBody = excerpt(requirement?.bodyMd.trim() ?? "", 6000)
  if (requirement) {
    sections.push({
      nodeKind: "requirement", heading: "上游需求",
      content: [requirement.title + versionLabel(requirement), requirementBody].filter(Boolean).join("\n"),
    })
  }

  const origins = upstream.filter((source) => source !== requirement)
  if (origins.length) {
    const lines = origins.slice(0, 12).map((source) => {
      const relation = { merge: "合并", split: "拆分", derive: "快捷" }[source.relation]
      const title = `${relation}来源 · ${kindNames[source.nodeKind]} · ${source.title}${versionLabel(source)}`
      const body = source.bodyMd.trim()
      // Merged requirements already contain their sources' original Markdown.
      return body && !requirementBody.includes(body) ? title + "\n" + excerpt(body, 480) : title
    })
    if (origins.length > lines.length) lines.push(`其余 ${origins.length - lines.length} 条来源已省略`)
    sections.push({ nodeKind: origins[0].nodeKind, heading: "上游议题与提案", content: lines.join("\n") })
  }

  const siblings = requirement ? rows<Pick<WorkNode, "id" | "title" | "status" | "stage">>(db, `
      SELECT n.id,n.title,n.status,${taskStageSql} AS stage FROM node_edges e
      JOIN nodes n ON n.id=e.target_node_id WHERE e.source_node_id=? AND e.relation='derive'
        AND e.is_visual_only=0 AND n.id!=? AND n.node_kind='task'
        AND n.archived_at IS NULL AND n.project_id IS ? ORDER BY n.rowid`,
      requirement.id, task.id, task.projectId) : []
  if (siblings.length) {
    const completed = siblings.filter((item) => item.status === "completed").length
    const lines = siblings.slice(0, 8).map((item) =>
      `${item.title} · ${item.status === "snoozed" ? "已冻结" : stageNames[item.stage!]}`)
    if (siblings.length > lines.length) lines.push(`其余 ${siblings.length - lines.length} 个 Task 已省略`)
    sections.push({
      nodeKind: "task", heading: "同需求其他 Task 进度（仅供参考）",
      content: [`已完成 ${completed}/${siblings.length}`, ...lines].join("\n"),
    })
  }

  const references = rows<Pick<WorkNode, "id" | "title" | "nodeKind">>(db, `
    SELECT n.id,n.title,n.node_kind FROM nodes n WHERE n.project_id IS ? AND n.archived_at IS NULL
      AND n.id IN (
        SELECT source_node_id FROM node_edges WHERE target_node_id=? AND relation='reference'
        UNION SELECT target_node_id FROM node_edges WHERE source_node_id=? AND relation='reference'
      ) ORDER BY n.rowid`, task.projectId, task.id, task.id)
  if (references.length) {
    const lines = references.slice(0, 8).map((item) => kindNames[item.nodeKind] + " · " + item.title)
    if (references.length > lines.length) lines.push(`其余 ${references.length - lines.length} 条引用已省略`)
    sections.push({
      nodeKind: "note", heading: "引用（仅供参考，不属于执行范围）",
      content: lines.join("\n"),
    })
  }
  // Even references outside the display limit affect what was reviewed.
  return { upstream: upstream.map((item) => [item.id, item.bodyRevision]), siblings, references }
}

function projectIssue(id: string | null, path: string | null) {
  if (id) return /^[\w][\w.:-]*$/.test(id) ? null : "请填写有效的 T3 项目 ID"
  if (!path || !isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory())
    return "请在项目设置填写本机项目目录或 T3 项目 ID"
  return null
}

export function previewHandoff(db: DB, taskId: string, streamId?: string): HandoffPreview {
  const task = node(db, taskId)
  if (!task.streamId) return invalid("请选择 Task")
  const stream = getStream(db, streamId ?? task.streamId)
  if (stream.taskNodeId !== taskId) return conflict("执行线不属于该 Task")
  return buildHandoffPreview(db, task, stream, binding(db, stream.id))
}

export function buildHandoffPreview(db: DB, task: WorkNode, stream: ExecutionStream, link?: Binding): HandoffPreview {
  const p = task.projectId ? project(db, task.projectId) : null
  const configuration = p && !link ? {
    name: p.name,
    id: p.id,
    localPath: p.localPath?.trim() || null,
    t3ProjectId: p.t3ProjectId?.trim() || null,
    t3EnvironmentId: p.t3EnvironmentId?.trim() || null,
  } : null
  const target = link ? link.dispatchProject : configuration?.t3ProjectId || configuration?.localPath || null
  const environment = link ? link.environmentId : configuration?.t3EnvironmentId ?? null
  let mode: HandoffPreview["mode"] = "blocked"
  let issue: string | null = null
  if (task.status === "snoozed") {
    issue = "Task 已冻结。请先手动解冻，再核对并确认发送。"
    if (task.cryoOverride === "frozen") mode = "thaw"
  } else if (task.status !== "open" || stream.handoffReadyAt || stream.stage === "completed") {
    issue = stream.handoffReadyAt ? "该批次已交付，请在主线继续整合。" : "Task 已完成，无需再次派发。"
  } else if (link) {
    const known = link.syncState === "stage_pending" ||
      (link.syncState === "synced" && (runStatus(link.runStatusRaw) || link.pendingRequestCount))
    if (link.t3ThreadId && known) {
      mode = "send"
    } else if (!link.t3ThreadId && (!target || !link.dispatchCode)) {
      issue = "缺少原派发信息，请先在 T3 核对会话。"
    } else if (!link.t3ThreadId && link.syncState === "error") {
      mode = "retry"
    } else {
      mode = "sync"
      issue = "会话状态尚未确认。请先同步核对，核对不会发送消息。"
    }
  } else if (!configuration) {
    issue = "此 Task 没有所属项目。请在项目下新建 Task，并填写本机目录或 T3 项目标识。"
  } else {
    issue = projectIssue(configuration.t3ProjectId, configuration.localPath)
    mode = issue ? "configure" : "dispatch"
  }

  const sections: HandoffSection[] = [
    { heading: "所属项目", content: p?.name ?? "无项目" },
  ]
  if (target) sections.push({
    heading: link ? "原派发项目" : configuration?.t3ProjectId ? "T3 项目标识" : "本机目录",
    content: target,
  })
  if (environment) sections.push({ heading: "T3 环境", content: environment })
  if (link?.t3ThreadId) sections.push({ heading: "原会话", content: link.t3ThreadId })
  if (link?.dispatchCode) sections.push({ heading: "派发编号", content: link.dispatchCode })
  const line = stream.kind === "main" ? "主线" : "仅此批次 · " + stream.title
  sections.push({
    heading: "执行范围",
    content: `${line} · 第 ${stream.roundNo} 轮 · ${stageNames[stream.stage]} · 版本 ${stream.stageRevision}`,
  }, {
    nodeKind: "task", heading: "Remy Task",
    content: [task.title + versionLabel(task), task.bodyMd].filter(Boolean).join("\n"),
  })
  const feedback = db.prepare(`
    SELECT summary FROM stage_history WHERE stream_id=? AND round_no=? AND action='returned'`
  ).get(stream.id, stream.roundNo)
  if (feedback?.summary) sections.push({ nodeKind: "note", heading: "人工退回意见", content: String(feedback.summary) })
  const batches = rows<Pick<ExecutionStream, "id" | "title" | "stage" | "stageRevision" | "roundNo" | "required" | "handoffReadyAt">>(db, `
      SELECT id,title,stage,stage_revision,round_no,required,handoff_ready_at FROM task_work_streams
      WHERE task_node_id=? AND kind='batch' AND cancelled_at IS NULL ORDER BY position`, task.id)
  if (stream.kind === "main" && batches.length) {
    sections.push({
      nodeKind: "task", heading: "批次进度（本次只派发主线）",
      content: batches.map((b) => `${b.title} · ${b.required ? "必需" : "可选"} · ${b.handoffReadyAt ? "已交付" : stageNames[b.stage]}`).join("\n"),
    })
  }
  const sources = appendRelatedContext(db, task, sections)
  const { id, kind, title, roundNo, stage, stageRevision } = stream
  const projectDefaultEngine = p?.defaultT3Engine ?? null
  const preview: Omit<HandoffPreview, "version"> = {
    projectDefaultEngine,
    defaultEngine: DEFAULT_T3_ENGINE,
    engineSource: link?.dispatchEngine ? "dispatch" : !link && projectDefaultEngine ? "project" : "default",
    taskId: task.id,
    stream: { id, kind, title, roundNo, stage, stageRevision },
    destination: target ? { project: target, environment } : null,
    mode,
    issue,
    configuration,
    link: link ? {
      dispatchEngine: link.dispatchEngine,
      status: t3Status(link),
      syncState: link.syncState,
      pendingRequestCount: link.pendingRequestCount,
      lastError: link.lastError,
      deepLink: link.deepLink, dispatchBaseRef: link.dispatchBaseRef,
    } : null,
    sections,
  }
  // Last sync timestamps and random stage report event IDs must not invalidate
  // the review. Consume it before the CLI call, even if delivery cannot be confirmed.
  const lastEvent = db.prepare(`
    SELECT id FROM activity_events WHERE stream_id=? AND type=? ORDER BY rowid DESC LIMIT 1`)
  const version = createHash("sha256").update(JSON.stringify([
    preview, task.projectId, task.bodyRevision, sources, batches, link?.id,
    link?.dispatchProject, link?.environmentId, link?.t3ThreadId,
    lastEvent.get(id, "t3.send_attempt")?.id, lastEvent.get(id, "t3.send")?.id, lastEvent.get(id, "t3.retry")?.id,
  ])).digest("hex")
  return { ...preview, version }
}
