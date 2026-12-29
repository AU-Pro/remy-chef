import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import * as S from "@remy/shared"
import { withTransaction, type DB } from "./db"
import {
  columns, context, event, nodes, Problem, project, projects, type Context,
} from "./domain/model"
import {
  createColumn, move, removeColumn, reorder, updateColumn,
} from "./domain/board"
import { resolveMedia } from "./domain/media"
import { detail, processDetail } from "./domain/nodes"
import { listCryoNodes, recordReminder, suggestMerge } from "./domain/cryo"
import { listSyncGaps, reportStage, taskExecution } from "./domain/t3"

// A node may also be nested in a process, a list or a conflict's details.
function agentOutput(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(agentOutput)
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "targetVersion")
      .map(([key, item]) => [key, agentOutput(item)]),
  )
}

export function agentError(error: unknown) {
  if (error instanceof Problem)
    return { code: error.code, message: error.message, details: agentOutput(error.details) }
  if (error instanceof z.ZodError)
    return { code: "invalid_input", message: "请检查参数", details: error.issues }
  return {
    code: "operation_failed",
    message: "Remy 操作失败",
  }
}

// MCP validates at registration's input boundary. CLI parses the same schema here.
function tool<T extends z.ZodObject>(
  name: string,
  command: string,
  description: string,
  schema: T,
  access: "read" | "write",
  execute: (c: Context, input: z.output<T>) => unknown,
) {
  function call(db: DB, input: z.output<T>) {
    const c = context(db, { actorKind: "agent", actorId: name, source: "remy-agent" })
    const result = access === "read" ? execute(c, input) : withTransaction(db, () => execute(c, input))
    return agentOutput(result)
  }
  return {
    name, command, description, schema,
    cli: (db: DB, raw: unknown) => call(db, schema.parse(raw)),
    register(server: McpServer, db: DB) {
      server.registerTool(name, {
        description,
        inputSchema: schema as z.ZodObject,
        annotations: { readOnlyHint: access === "read", openWorldHint: false },
      }, (input) => {
        try {
          // The SDK passes the output of this tool's registered schema.
          const value = call(db, input as z.output<T>)
          return { content: [{ type: "text", text: JSON.stringify(value) }] }
        } catch (error) {
          return {
            isError: true,
            content: [{ type: "text", text: JSON.stringify(agentError(error)) }],
          }
        }
      })
    },
  }
}

const empty = z.strictObject({})
const filter = z.strictObject({
  projectId: S.id.nullable().optional(),
  nodeKind: S.NodeKind.optional(),
})
const columnChange = z.strictObject({
  change: z.discriminatedUnion("action", [
    S.columnCreate.extend({ action: z.literal("create") }),
    S.columnPatch.extend({ action: z.literal("update"), columnId: S.id }),
    S.columnOrder.extend({ action: z.literal("reorder") }),
    S.columnDelete.extend({ action: z.literal("delete"), columnId: S.id }),
  ]),
})

export const agentTools = [
  tool("remy_list_projects", "projects list", "列出当前项目及 T3 绑定。", empty, "read",
    ({ db }) => projects(db)),
  tool("remy_list_nodes", "nodes list", "列出未归档节点。省略 projectId 查全部，null 查无项目。", filter, "read",
    ({ db }, { projectId, nodeKind }) => nodes(db,
      `(? OR n.project_id IS ?) AND (? IS NULL OR n.node_kind=?)
       ORDER BY n.last_progress_at DESC, n.id`,
      Number(projectId === undefined), projectId ?? null, nodeKind ?? null, nodeKind ?? null,
    ).map(({ bodyMd, ...summary }) => summary)),
  tool("remy_get_node", "nodes show", "读取正文、本机图片路径、上下游来源、Task 流转与各批次的回报版本。",
    z.strictObject({ nodeId: S.id }), "read", ({ db }, { nodeId }) => {
      const d = detail(db, nodeId)
      const urls = new Set(S.extractMediaImages(d.node.bodyMd).map(({ url }) => url))
      const media = Array.from(urls, (url) => ({ url, path: resolveMedia(db, url) }))
      if (d.node.nodeKind !== "task") return { ...d, media }
      return {
        ...d,
        media,
        process: processDetail(db, nodeId),
        ...taskExecution(db, nodeId),
      }
    }),
  tool("remy_list_cryo_nodes", "cryo list", "按工作台的冷冻阈值筛选，可指定项目与温度档位。",
    S.cryoQuery, "read", ({ db }, v) => listCryoNodes(db, v)),
  tool("remy_list_sync_gaps", "inspect sync", "列出漏报或同步中断的 T3 执行记录。",
    empty, "read", ({ db }) => listSyncGaps(db)),
  tool("remy_suggest_merge", "merge suggest", "将同项目议题或提案作为候选，交由用户在画布确认合并。",
    S.mergeSuggestion, "write", suggestMerge),
  tool("remy_record_reminder", "reminders record", "为节点记录一条巡检提醒。",
    S.reminderInput, "write", recordReminder),
  tool("remy_report_stage", "stage report",
    "按顺序回报当前执行线进度，最多到 human_accept。重试请复用 eventId，下一次回报请更新版本号与事件号。",
    S.stageReport, "write", reportStage),
  tool("remy_list_board_columns", "board columns list", "列出看板的有效列配置，不传 projectId 查全局模板。",
    z.strictObject({ projectId: S.id.optional() }), "read", ({ db }, { projectId }) => {
      const custom = projectId && project(db, projectId).boardMode === "custom"
      return columns(db, custom ? projectId : null)
    }),
  tool("remy_manage_board_columns", "board columns manage", "创建、更新、排序或删除泳道列。删除非空列需指定承接列。",
    columnChange, "write", (c, { change }) => {
      let result
      switch (change.action) {
        case "create": result = createColumn(c, change); break
        case "update": result = updateColumn(c, change.columnId, change); break
        case "reorder": result = reorder(c, change); break
        case "delete": result = removeColumn(c, change.columnId, change); break
      }
      event(c, "board.column." + change.action, null, { change, result })
      return result
    }),
  tool("remy_move_task", "task move", "调整卡片排序或移至与当前阶段相符的列。推进阶段请用 remy_report_stage。",
    S.BoardMove.omit({ action: true, reason: true }), "write", (c, v) => {
      const result = move(c, v)
      event(c, "board.moved", v.taskId, v, result.streamId)
      return result
    }),
]
