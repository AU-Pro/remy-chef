ALTER TABLE projects ADD COLUMN icon TEXT;

ALTER TABLE projects ADD COLUMN color TEXT
  CHECK (color IS NULL OR color IN (
    'slate', 'blue', 'cyan', 'teal', 'emerald',
    'amber', 'orange', 'rose', 'violet', 'pink'
  ));

ALTER TABLE projects ADD COLUMN default_t3_engine_json TEXT
  CHECK (
    default_t3_engine_json IS NULL OR
    (json_valid(default_t3_engine_json)
      AND json_type(default_t3_engine_json) = 'object')
  );

ALTER TABLE t3_thread_links ADD COLUMN dispatch_engine_json TEXT
  CHECK (
    dispatch_engine_json IS NULL OR
    (json_valid(dispatch_engine_json)
      AND json_type(dispatch_engine_json) = 'object')
  );

PRAGMA user_version=7;
