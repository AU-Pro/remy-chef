import type { Hono } from "hono"
import { cryoQuery, cryoThresholds } from "@remy/shared"
import { z } from "zod"
import { withTransaction, type DB } from "../db"
import { listCryoNodes, scanCryo, setCryoThresholds } from "../domain/cryo"
import { invalid } from "../domain/model"

export { startCryoScan } from "../domain/cryo"

export function registerCryo(app: Hono<{ Bindings: { incoming?: { url?: string } } }>, db: DB) {
  app.get("/api/cryo", (h) => {
    const query = h.req.query()
    const input = cryoQuery.parse(query.projectId === "none" ? { ...query, projectId: null } : query)
    return h.json(listCryoNodes(db, input))
  })
  app.put("/api/cryo/thresholds", async (h) => {
    const body = await h.req.json().catch(() => invalid("请求需要有效的 JSON"))
    const thresholds = cryoThresholds.parse(body)
    return h.json(withTransaction(db, () => setCryoThresholds(db, thresholds)))
  })
  app.post("/api/cryo/scan", async (h) => {
    const body = await h.req.text()
    if (body) {
      let input: unknown
      try {
        input = JSON.parse(body)
      } catch {
        return invalid("请求需要有效的 JSON")
      }
      z.strictObject({}).parse(input)
    }
    return h.json(scanCryo(db))
  })
}
