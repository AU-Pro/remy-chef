import { stages, type Pipeline, type WorkNode } from "@remy/shared"
import { rows, type DB } from "../db"
import { project, projects } from "./model"

export function pipeline(db: DB, space: string): Pipeline {
  const pid = space === "all" || space === "none" ? null : project(db, space).id
  const result: Pipeline = {
    space,
    projects: space === "all" ? projects(db).length : Number(pid !== null),
    topics: { open: 0, merged: 0, snoozed: 0 },
    requirements: { open: 0, completed: 0 },
    tasks: { active: 0, completed: 0, total: 0 },
    progress: 0,
  }
  const counts = rows<
    Pick<WorkNode, "nodeKind" | "status" | "stage"> & { count: number }
  >(
    db,
    `SELECT n.node_kind,n.status,s.stage,count(*) AS count FROM nodes n
     LEFT JOIN task_work_streams s ON s.task_node_id=n.id AND s.kind='main' AND s.cancelled_at IS NULL
     WHERE n.archived_at IS NULL AND (?='all' OR n.project_id IS ?)
     GROUP BY n.node_kind,n.status,s.stage`,
    space,
    pid,
  )
  let stageSum = 0
  for (const { nodeKind, status, stage, count } of counts) {
    if (nodeKind === "idea" || nodeKind === "proposal") {
      if (status !== "completed") result.topics[status] += count
    } else if (nodeKind === "requirement") {
      if (status === "open" || status === "completed")
        result.requirements[status] += count
    } else if (nodeKind === "task") {
      result.tasks.total += count
      result.tasks[status === "completed" ? "completed" : "active"] += count
      if (stage !== null) stageSum += count * (stages.indexOf(stage) + 1)
    }
  }
  if (result.tasks.total)
    result.progress = stageSum / (stages.length * result.tasks.total)
  return result
}
