ALTER TABLE nodes ADD COLUMN border_width INTEGER NOT NULL DEFAULT 0 CHECK(border_width BETWEEN 0 AND 4);
ALTER TABLE nodes ADD COLUMN border_color TEXT;
ALTER TABLE nodes ADD COLUMN archive_source TEXT CHECK(archive_source IN ('archive','undo_create'));
ALTER TABLE nodes ADD COLUMN archive_order INTEGER;

-- In older versions undoing a creation wrote node.archived with a 撤销
-- summary. A later manual archive or redo supersedes that placeholder.
UPDATE nodes SET archive_source = CASE WHEN (
  SELECT json_extract(payload_json,'$.summary') FROM activity_events
  WHERE node_id=nodes.id AND type='node.archived' ORDER BY rowid DESC LIMIT 1
) LIKE '撤销%' THEN 'undo_create' ELSE 'archive' END
WHERE archived_at IS NOT NULL;

-- Direct archives had no summary. Replays keep the original timestamp and
-- order. Rows without any audit event remain visible and tie-break by id.
UPDATE nodes SET archive_order = (
  SELECT coalesce(max(rowid) FILTER (WHERE json_extract(payload_json,'$.summary') IS NULL), max(rowid))
  FROM activity_events WHERE node_id=nodes.id AND type='node.archived'
) WHERE archive_source='archive';

PRAGMA user_version=11;
