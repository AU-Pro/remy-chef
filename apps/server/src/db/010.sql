CREATE TABLE canvas_images (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id),
  media_id TEXT NOT NULL,
  x REAL NOT NULL,
  y REAL NOT NULL,
  layout_revision INTEGER NOT NULL DEFAULT 1 CHECK(layout_revision>=1),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX canvas_images_space ON canvas_images(project_id,archived_at,created_at,id);

CREATE TABLE node_images (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES nodes(id),
  image_id TEXT NOT NULL REFERENCES canvas_images(id),
  position INTEGER NOT NULL CHECK(position>=0),
  UNIQUE(node_id,image_id),
  UNIQUE(node_id,position)
) STRICT;
CREATE INDEX image_references ON node_images(image_id);

CREATE TABLE board_dividers (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id),
  column_id TEXT NOT NULL REFERENCES board_columns(id) ON DELETE CASCADE,
  after_task_id TEXT NOT NULL REFERENCES nodes(id),
  -- Task IDs already identify their project, including the unassigned row.
  UNIQUE(column_id,after_task_id)
) STRICT;
CREATE INDEX task_dividers ON board_dividers(after_task_id);

PRAGMA user_version=10;
