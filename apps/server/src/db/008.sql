-- The original colour fields have preset-only CHECKs, and card_color also
-- requires a Task. Move existing values without rebuilding either table.
ALTER TABLE nodes ADD COLUMN mark_color TEXT;
ALTER TABLE nodes ADD COLUMN icon TEXT;
ALTER TABLE nodes ADD COLUMN icon_color TEXT;
UPDATE nodes SET mark_color=card_color, card_color=NULL WHERE card_color IS NOT NULL;

ALTER TABLE projects ADD COLUMN identity_color TEXT;
ALTER TABLE projects ADD COLUMN icon_color TEXT;
UPDATE projects SET identity_color=color, color=NULL WHERE color IS NOT NULL;

-- A completion no longer implies acceptance. Leave custom wording alone.
UPDATE board_columns SET subtitle='已完成的任务'
WHERE name='已完成' AND subtitle='已通过验收' AND column_type='done'
  AND bound_stages_json='["completed"]';

PRAGMA user_version=8;
