import { describe, it } from "node:test"
import assert from "node:assert/strict"
import type { ArchivedTask, Board, BoardTask, Column, Project } from "../packages/shared/src"
import {
  buildProjectRows,
  emptyGroups,
  groupTasks,
  insertHiddenNeighbors,
  matchesQuick,
  pickNextTask,
  projectKeyOf,
  projectOrder,
  moveProject,
} from "../apps/web/src/features/board/board-matrix"

const attention = (patch: Partial<BoardTask["attention"]> = {}): BoardTask["attention"] => ({
  needsMe: false, running: false, abnormal: false, pendingRequestCount: 0,
  stagePending: false, dispatchFailed: false, mainDispatched: false, stalledDays: 0,
  ...patch,
})

const task = (id: string, patch: Partial<BoardTask> = {}): BoardTask => ({
  id, title: id, nodeKind: "task", projectId: "p1", projectName: "项目一",
  importance: 0, urgency: 0, cardColor: null, attention: attention(),
  stage: "clarify", streamId: "s-" + id, stageRevision: 1, status: "open",
  globalBoardColumnId: "c1", boardColumnId: "c1", globalBoardPosition: 1, boardPosition: 1,
  createdAt: id, lastProgressAt: "2026-01-01T00:00:00.000Z",
  ...patch,
} as BoardTask)

const column = (id: string, boundStages: Column["boundStages"] = ["clarify"]): Column =>
  ({ id, name: id, boundStages, subtitle: null, columnType: "custom", colorToken: null } as Column)

const project = (id: string, sortKey = 1): Project =>
  ({ id, name: id, sortKey, kind: "workstream", icon: null, color: null } as Project)

describe("看板矩阵纯函数", () => {
  it("按项目分组并保留列内相对顺序，空列仍给出全部列键", () => {
    const columns = [column("c1"), column("c2")]
    const tasks = [
      task("a", { globalBoardColumnId: "c1" }),
      task("b", { globalBoardColumnId: "c2", projectId: "p2" }),
      task("c", { globalBoardColumnId: "c1" }),
    ]
    assert.equal(projectKeyOf(task("n", { projectId: null })), "none")
    assert.deepEqual(groupTasks(tasks.filter((item) => item.projectId === "p1"), columns, "global"), {
      c1: ["a", "c"], c2: [],
    })
    assert.deepEqual(emptyGroups(columns), { c1: [], c2: [] })
  })

  it("快捷筛选按 AND 组合，停滞要求任务仍开放", () => {
    const open = task("a", { attention: attention({ needsMe: true, stalledDays: 8 }), importance: 5, urgency: 5 })
    assert.equal(matchesQuick(open, ["needsMe", "urgent"], 7), true)
    assert.equal(matchesQuick(task("s", { importance: 6, urgency: 6 }), ["urgent"], 7), true)
    assert.equal(matchesQuick(task("p3", { importance: 2, urgency: 2 }), ["urgent"], 7), false)
    assert.equal(matchesQuick(open, ["stalled"], 7), true)
    assert.equal(matchesQuick({ ...open, status: "completed" }, ["stalled"], 7), false)
    assert.equal(matchesQuick(task("b"), ["running"], 7), false)
  })

  it("项目行只按给定顺序，空项目默认隐藏且无项目垫底", () => {
    const data = {
      columns: [column("c1")],
      stalledThresholdDays: 7,
      lineage: {},
      tasks: [
        task("a", { projectId: "p1", attention: attention({ needsMe: true }) }),
        task("b", { projectId: "p2", importance: 5, urgency: 5, lastProgressAt: "2026-02-01T00:00:00.000Z" }),
        task("c", { projectId: null, projectName: null }),
      ],
    } as Board
    const hidden = buildProjectRows({
      data, projects: [project("p2"), project("p1"), project("p3")],
      filter: "all", track: "global", filters: { quick: [], showEmpty: false },
    })
    assert.deepEqual(hidden.map((row) => row.key), ["p2", "p1", "none"])
    const shown = buildProjectRows({
      data, projects: [project("p2"), project("p1"), project("p3")],
      filter: "all", track: "global", filters: { quick: [], showEmpty: true },
    })
    assert.ok(shown.some((row) => row.key === "p3" && row.total === 0))
  })

  it("归档按项目保留服务端顺序，仅有归档的项目和无项目仍可见，归档不参与统计、列排序或派发", () => {
    const archive = (id: string, projectId: string | null): ArchivedTask => ({
      id, title: id, projectId, archivedAt: "2026-01-01T00:00:00.000Z",
      icon: null, iconColor: null, cardColor: null, cardWash: null, borderColor: null, borderWidth: 0,
    })
    const data: Board = {
      columns: [column("c1")], tasks: [task("open")], stalledThresholdDays: 7, lineage: {},
      archivedTasks: [
        archive("z", "p1"), archive("p2-only", "p2"), archive("a", "p1"),
        archive("no-project", null), archive("removed", "gone"),
      ],
    }
    const options = {
      data, projects: [project("p1"), project("p2"), project("empty")], filter: "all",
      track: "global" as const, filters: { quick: [], showEmpty: false },
    }
    const rows = buildProjectRows(options)
    assert.deepEqual(rows.map((row) => [row.key, row.archivedTasks.map((item) => item.id)]), [
      ["p1", ["z", "a"]], ["p2", ["p2-only"]], ["none", ["no-project"]],
    ])
    assert.deepEqual(rows.map((row) => [row.total, row.completed, row.needsMe, row.nextTask?.id]), [
      [1, 0, 0, "open"], [0, 0, 0, undefined], [0, 0, 0, undefined],
    ])
    assert.deepEqual(groupTasks(rows[0].visibleTasks, data.columns, "global"), { c1: ["open"] })
    assert.deepEqual(buildProjectRows({ ...options, filter: "p2" }), [rows[1]])
    assert.deepEqual(buildProjectRows({ ...options, filters: { quick: ["running"], showEmpty: false } }), [])
  })

  it("跨行插入只重排可见项目，筛选隐藏和归档项目保位，新项目追加", () => {
    const original = ["a", "hidden", "b", "archived", "c", "d"]
    const current = projectOrder(original, [project("b"), project("hidden"), project("new")])
    const visible = ["a", "b", "c", "d"]
    const moved = moveProject(current, visible, "d", "a")
    assert.deepEqual(moved, ["d", "hidden", "a", "archived", "b", "c", "new"])
    assert.deepEqual(moveProject(current, visible, "a", "c"), ["b", "hidden", "c", "archived", "a", "d", "new"])
    assert.deepEqual(projectOrder(moved, [project("archived"), project("new")]), moved)
    assert.deepEqual(current, [...original, "new"])
    assert.deepEqual(visible, ["a", "b", "c", "d"])
  })

  it("原位松开、拖至无项目或拖动目标已隐藏时不保存", () => {
    const current = ["a", "b", "hidden"]
    const visible = ["a", "b"]
    assert.equal(moveProject(current, visible, "a", "a"), current)
    assert.equal(moveProject(current, visible, "a", "none"), current)
    assert.equal(moveProject(current, visible, "hidden", "b"), current)
  })

  it("派发下一个只选未派发主线，并按优先级和列位置稳定排序", () => {
    const columns = [column("c1"), column("c2")]
    const next = pickNextTask([
      task("late", { importance: 5, urgency: 5, globalBoardColumnId: "c2", attention: attention() }),
      task("early", { importance: 5, urgency: 5, globalBoardColumnId: "c1", attention: attention() }),
      task("done", { stage: "completed", status: "completed" }),
      task("sent", { attention: attention({ mainDispatched: true }) }),
    ], columns, "global")
    assert.equal(next?.id, "early")
    assert.equal(pickNextTask([
      task("p0", { importance: 5, urgency: 5, attention: attention() }),
      task("s-rank", { importance: 6, urgency: 6, attention: attention() }),
    ], columns, "global")?.id, "s-rank")
  })

  it("隐藏邻居时按完整列计算前后锚点，空可见列追加到末尾", () => {
    assert.deepEqual(insertHiddenNeighbors({
      fullTarget: ["h1", "v1", "h2", "v2"],
      visibleTarget: ["v1", "task", "v2"],
      taskId: "task",
    }), { order: ["h1", "v1", "h2", "task", "v2"], beforeTaskId: "v2", afterTaskId: "h2" })
    assert.deepEqual(insertHiddenNeighbors({
      fullTarget: ["h1", "h2"],
      visibleTarget: ["task"],
      taskId: "task",
    }), { order: ["h1", "h2", "task"], beforeTaskId: undefined, afterTaskId: "h2" })
  })
})
