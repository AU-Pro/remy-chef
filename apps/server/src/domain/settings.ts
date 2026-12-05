import type { Settings } from "@remy/shared"
import { now, rows, run, type DB } from "../db"
import type { Context } from "./model"

export function getSettings(db: DB): Settings {
  return Object.fromEntries(
    rows<{ key: string; valueJson: string }>(
      db,
      "SELECT key,value_json FROM app_settings WHERE key IN ('theme','navDock','navCollapsed')",
    ).map((r) => [r.key, JSON.parse(r.valueJson)]),
  ) as Settings
}
export function updateSettings(c: Context, v: Partial<Settings>) {
  for (const [k, value] of Object.entries(v))
    run(
      c.db,
      "UPDATE app_settings SET value_json=?,updated_at=? WHERE key=?",
      JSON.stringify(value),
      now(),
      k,
    )
  return getSettings(c.db)
}
