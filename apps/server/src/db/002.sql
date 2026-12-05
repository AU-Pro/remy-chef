CREATE TABLE md_drafts (
 id TEXT PRIMARY KEY,
 title TEXT NOT NULL CHECK(length(trim(title))>0),
 body_md TEXT NOT NULL DEFAULT '',
 project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','converted','archived')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
 pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
 converted_node_ids_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(converted_node_ids_json) AND json_type(converted_node_ids_json)='array'),
 converted_at TEXT,
 archived_at TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 CHECK((status='archived')=(archived_at IS NOT NULL)),
 CHECK(status!='converted' OR converted_at IS NOT NULL)
) STRICT;
CREATE INDEX drafts_recent ON md_drafts(status,pinned DESC,updated_at DESC);
PRAGMA user_version=2;
