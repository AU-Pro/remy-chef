ALTER TABLE nodes ADD COLUMN card_color TEXT CHECK (
  card_color IS NULL OR
  (node_kind = 'task' AND card_color IN ('muted', 'primary', 'info', 'warning', 'success', 'destructive'))
);
PRAGMA user_version = 3;
