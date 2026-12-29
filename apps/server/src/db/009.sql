-- The caller disables foreign keys before BEGIN and checks the rebuilt table
-- before committing. Preserve rowid because lineage queries use its ordering.
CREATE TABLE nodes_new (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id),
  node_kind TEXT NOT NULL CHECK(node_kind IN ('idea','proposal','requirement','task','note')),
  title TEXT NOT NULL,
  body_md TEXT NOT NULL DEFAULT '',
  body_revision INTEGER NOT NULL DEFAULT 1 CHECK(body_revision>=1),
  layout_revision INTEGER NOT NULL DEFAULT 1 CHECK(layout_revision>=1),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','snoozed','merged','completed')),
  importance INTEGER NOT NULL DEFAULT 0 CHECK(importance BETWEEN 0 AND 6),
  urgency INTEGER NOT NULL DEFAULT 0 CHECK(urgency BETWEEN 0 AND 6),
  target_version TEXT,
  canvas_frame_id TEXT REFERENCES canvas_frames(id) ON DELETE SET NULL,
  x REAL NOT NULL,
  y REAL NOT NULL,
  board_column_id TEXT REFERENCES board_columns(id) ON DELETE RESTRICT,
  board_position INTEGER CHECK(board_position>=0),
  global_board_column_id TEXT REFERENCES board_columns(id) ON DELETE RESTRICT,
  global_board_position INTEGER CHECK(global_board_position>=0),
  last_progress_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  cryo_override TEXT NOT NULL DEFAULT 'none' CHECK(cryo_override IN ('none','frozen','thawed')),
  completed_at TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  card_color TEXT CHECK (
    card_color IS NULL OR
    (node_kind = 'task' AND card_color IN ('muted', 'primary', 'info', 'warning', 'success', 'destructive'))
  ),
  mark_color TEXT,
  icon TEXT,
  icon_color TEXT,
  card_wash TEXT CHECK(card_wash IS NULL OR card_wash IN ('deeper','fade')),
  CHECK((status='completed')=(completed_at IS NOT NULL)),
  CHECK((node_kind='task')=(board_column_id IS NOT NULL)
    AND (node_kind='task')=(board_position IS NOT NULL)
    AND (node_kind='task')=(global_board_column_id IS NOT NULL)
    AND (node_kind='task')=(global_board_position IS NOT NULL))
) STRICT;

INSERT INTO nodes_new (
  rowid, id, project_id, node_kind, title, body_md, body_revision, layout_revision, status,
  importance, urgency, target_version, canvas_frame_id, x, y,
  board_column_id, board_position, global_board_column_id, global_board_position,
  last_progress_at, cryo_override, completed_at, archived_at, created_at, updated_at,
  card_color, mark_color, icon, icon_color, card_wash
)
SELECT
  rowid, id, project_id, node_kind, title, body_md, body_revision, layout_revision, status,
  CASE importance WHEN 0 THEN 0 WHEN 1 THEN 2 WHEN 2 THEN 4 WHEN 3 THEN 5 END,
  CASE urgency WHEN 0 THEN 0 WHEN 1 THEN 2 WHEN 2 THEN 4 WHEN 3 THEN 5 END,
  target_version, canvas_frame_id, x, y,
  board_column_id, board_position, global_board_column_id, global_board_position,
  last_progress_at, cryo_override, completed_at, archived_at, created_at, updated_at,
  card_color, mark_color, icon, icon_color, NULL
FROM nodes ORDER BY rowid;

DROP TABLE nodes;
ALTER TABLE nodes_new RENAME TO nodes;
CREATE INDEX project_board ON nodes(project_id,board_column_id,board_position);
CREATE INDEX global_board ON nodes(global_board_column_id,global_board_position);
CREATE INDEX active_project ON nodes(project_id,archived_at);
CREATE INDEX frame_members ON nodes(canvas_frame_id);
