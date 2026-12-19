import {
  priorityOf,
  stages,
  type Board,
  type BoardTask,
  type Column,
  type Priority,
  type Project,
} from "@remy/shared"

export type BoardGroups = Record<string, string[]>
export type QuickFilter = "needsMe" | "urgent" | "running" | "stalled"

export type ProjectRow = {
  key: string
  project: Project | null
  tasks: BoardTask[]
  visibleTasks: BoardTask[]
  completed: number
  total: number
  needsMe: number
  highestPriority: Priority | null
  lastActivityAt: string | null
  nextTask: BoardTask | null
}

export type BoardFilterState = {
  quick: QuickFilter[]
  showEmpty: boolean
}

export const COLLAPSED_KEY = "remy.board.collapsed.v1"
export const EMPTY_KEY = "remy.board.showEmpty.v1"

export function projectKeyOf(task: Pick<BoardTask, "projectId">) {
  return task.projectId ?? "none"
}

export function columnIdOf(task: BoardTask, track: "global" | "project") {
  return (track === "global" ? task.globalBoardColumnId : task.boardColumnId) ?? ""
}

export function emptyGroups(columns: Column[]): BoardGroups {
  return Object.fromEntries(columns.map((column) => [column.id, []]))
}

export function groupTasks(tasks: BoardTask[], columns: Column[], track: "global" | "project"): BoardGroups {
  const groups = emptyGroups(columns)
  for (const task of tasks) {
    const id = columnIdOf(task, track)
    if (groups[id]) groups[id].push(task.id)
  }
  return groups
}

export function matchesQuick(
  task: BoardTask,
  quick: QuickFilter[],
  stalledThresholdDays: number,
) {
  return quick.every((filter) => {
    if (filter === "needsMe") return task.attention.needsMe
    if (filter === "urgent") {
      const priority = priorityOf(task.importance, task.urgency)
      return priority === "P0" || priority === "P1"
    }
    if (filter === "running") return task.attention.running
    return task.status === "open" && task.attention.stalledDays >= stalledThresholdDays
  })
}

const priorityRank: Record<Priority, number> = { P0: 0, P1: 1, P2: 2 }

export function pickNextTask(
  tasks: BoardTask[],
  columns: Column[],
  track: "global" | "project",
) {
  const columnIndex = new Map(columns.map((column, index) => [column.id, index]))
  const candidates = tasks.filter((task) =>
    task.status === "open" &&
    task.stage !== "completed" &&
    stages.indexOf(task.stage) >= stages.indexOf("clarify") &&
    stages.indexOf(task.stage) <= stages.indexOf("testing") &&
    task.attention.mainDispatched === false &&
    !!task.streamId,
  )
  return [...candidates].sort((a, b) => {
    const pa = priorityOf(a.importance, a.urgency)
    const pb = priorityOf(b.importance, b.urgency)
    const ra = pa ? priorityRank[pa] : 3
    const rb = pb ? priorityRank[pb] : 3
    if (ra !== rb) return ra - rb
    const ca = columnIndex.get(columnIdOf(a, track)) ?? 99
    const cb = columnIndex.get(columnIdOf(b, track)) ?? 99
    if (ca !== cb) return ca - cb
    const posA = (track === "global" ? a.globalBoardPosition : a.boardPosition) ?? 0
    const posB = (track === "global" ? b.globalBoardPosition : b.boardPosition) ?? 0
    if (posA !== posB) return posA - posB
    return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
  })[0] ?? null
}

function highestOpenPriority(tasks: BoardTask[]): Priority | null {
  let best: Priority | null = null
  for (const task of tasks) {
    if (task.status !== "open") continue
    const priority = priorityOf(task.importance, task.urgency)
    if (!priority) continue
    if (!best || priorityRank[priority] < priorityRank[best]) best = priority
  }
  return best
}

export function buildProjectRows({
  data,
  projects,
  filter,
  track,
  filters,
}: {
  data: Board
  projects: Project[]
  filter: string
  track: "global" | "project"
  filters: BoardFilterState
}): ProjectRow[] {
  const byProject = new Map<string, BoardTask[]>()
  for (const task of data.tasks) {
    const key = projectKeyOf(task)
    const list = byProject.get(key) ?? []
    list.push(task)
    byProject.set(key, list)
  }
  const keys = filter === "all"
    ? [...projects.map((project) => project.id), "none"]
    : [filter]
  const rows: ProjectRow[] = []
  for (const key of keys) {
    const project = projects.find((item) => item.id === key) ?? null
    const tasks = byProject.get(key) ?? []
    if (!filters.showEmpty && !tasks.length && filter === "all") continue
    if (filter !== "all" && filter !== key) continue
    const visibleTasks = tasks.filter((task) => matchesQuick(task, filters.quick, data.stalledThresholdDays))
    const open = tasks.filter((task) => task.status === "open")
    rows.push({
      key,
      project,
      tasks,
      visibleTasks,
      completed: tasks.filter((task) => task.stage === "completed" || task.status === "completed").length,
      total: tasks.length,
      needsMe: new Set(tasks.filter((task) => task.attention.needsMe).map((task) => task.id)).size,
      highestPriority: highestOpenPriority(open),
      lastActivityAt: tasks.map((task) => task.lastProgressAt).sort().at(-1) ?? null,
      nextTask: pickNextTask(visibleTasks, data.columns, track),
    })
  }
  if (filters.quick.length && !rows.some((row) => row.visibleTasks.length)) return []
  return rows.sort((a, b) => {
    if (a.key === "none") return 1
    if (b.key === "none") return -1
    if (a.needsMe !== b.needsMe) return b.needsMe - a.needsMe
    const pa = a.highestPriority ? priorityRank[a.highestPriority] : 3
    const pb = b.highestPriority ? priorityRank[b.highestPriority] : 3
    if (pa !== pb) return pa - pb
    const ta = a.lastActivityAt ?? ""
    const tb = b.lastActivityAt ?? ""
    if (ta !== tb) return tb.localeCompare(ta)
    const sa = a.project?.sortKey ?? 0
    const sb = b.project?.sortKey ?? 0
    if (sa !== sb) return sa - sb
    return a.key.localeCompare(b.key)
  })
}

export function insertHiddenNeighbors({
  fullTarget,
  visibleTarget,
  taskId,
}: {
  fullTarget: string[]
  visibleTarget: string[]
  taskId: string
}) {
  const without = fullTarget.filter((id) => id !== taskId)
  const visibleWithout = visibleTarget.filter((id) => id !== taskId)
  const index = visibleTarget.indexOf(taskId)
  const successor = visibleTarget[index + 1]
  const predecessor = visibleTarget[index - 1]
  let insertAt = without.length
  if (successor) {
    const at = without.indexOf(successor)
    if (at >= 0) insertAt = at
  } else if (predecessor) {
    const at = without.indexOf(predecessor)
    if (at >= 0) insertAt = at + 1
  } else if (!visibleWithout.length) {
    insertAt = without.length
  }
  const next = [...without]
  next.splice(insertAt, 0, taskId)
  const placed = next.indexOf(taskId)
  return {
    order: next,
    beforeTaskId: next[placed + 1],
    afterTaskId: next[placed - 1],
  }
}

export function readCollapsed(existing: Iterable<string>) {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]")
    const known = new Set(existing)
    return new Set((Array.isArray(raw) ? raw : []).filter((key) => typeof key === "string" && known.has(key)))
  } catch {
    return new Set<string>()
  }
}

export function writeCollapsed(keys: Iterable<string>) {
  localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...keys]))
}

export function cloneGroups(groups: BoardGroups): BoardGroups {
  return Object.fromEntries(Object.entries(groups).map(([key, ids]) => [key, [...ids]]))
}
