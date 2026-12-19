ALTER TABLE node_edges ADD COLUMN source_side TEXT NOT NULL DEFAULT 'right'
  CHECK(source_side IN ('left','right','top','bottom'));
ALTER TABLE node_edges ADD COLUMN target_side TEXT NOT NULL DEFAULT 'left'
  CHECK(target_side IN ('left','right','top','bottom'));
PRAGMA user_version=6;
