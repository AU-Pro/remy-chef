CREATE TABLE projects (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('code','workstream')), local_path TEXT, t3_environment_id TEXT, t3_project_id TEXT,
 board_mode TEXT NOT NULL DEFAULT 'global' CHECK(board_mode IN ('global','custom')), sort_key INTEGER NOT NULL DEFAULT 0, archived_at TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE TABLE board_columns (
 id TEXT PRIMARY KEY, scope TEXT NOT NULL CHECK(scope IN ('global','project')), project_id TEXT REFERENCES projects(id), name TEXT NOT NULL, subtitle TEXT,
 column_type TEXT NOT NULL CHECK(column_type IN ('backlog','active','review','done','custom')),
 bound_stages_json TEXT NOT NULL CHECK(json_valid(bound_stages_json) AND json_type(bound_stages_json)='array'),
 color_token TEXT CHECK(color_token IN ('muted','primary','info','warning','success','destructive')),
 position INTEGER NOT NULL CHECK(position>=0), updated_by TEXT NOT NULL CHECK(updated_by IN ('human','agent')), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 CHECK((scope='global') = (project_id IS NULL))
) STRICT;
CREATE TRIGGER validate_bindings_0 BEFORE INSERT ON board_columns WHEN EXISTS (
 SELECT value FROM json_each(NEW.bound_stages_json) GROUP BY value HAVING count(*)>1 OR type!='text' OR value NOT IN ('clarify','plan','review_plan','coding','review','testing','human_accept','completed')
) BEGIN SELECT RAISE(ABORT,'invalid stage binding'); END;
CREATE TRIGGER validate_bindings_1 BEFORE UPDATE OF bound_stages_json ON board_columns WHEN EXISTS (
 SELECT value FROM json_each(NEW.bound_stages_json) GROUP BY value HAVING count(*)>1 OR type!='text' OR value NOT IN ('clarify','plan','review_plan','coding','review','testing','human_accept','completed')
) BEGIN SELECT RAISE(ABORT,'invalid stage binding'); END;
CREATE TABLE canvas_frames (
 id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id), title TEXT NOT NULL, x REAL NOT NULL, y REAL NOT NULL, width REAL NOT NULL CHECK(width>0), height REAL NOT NULL CHECK(height>0),
 style_variant TEXT NOT NULL CHECK(style_variant IN ('default','inverse','ghost')), z_index INTEGER NOT NULL, sort_key INTEGER NOT NULL, layout_revision INTEGER NOT NULL DEFAULT 1 CHECK(layout_revision>=1), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE TABLE nodes (
 id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id), node_kind TEXT NOT NULL CHECK(node_kind IN ('idea','proposal','requirement','task','note')), title TEXT NOT NULL, body_md TEXT NOT NULL DEFAULT '',
 body_revision INTEGER NOT NULL DEFAULT 1 CHECK(body_revision>=1), layout_revision INTEGER NOT NULL DEFAULT 1 CHECK(layout_revision>=1), status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','snoozed','merged','completed')),
 importance INTEGER NOT NULL DEFAULT 0 CHECK(importance BETWEEN 0 AND 3), urgency INTEGER NOT NULL DEFAULT 0 CHECK(urgency BETWEEN 0 AND 3), target_version TEXT,
 canvas_frame_id TEXT REFERENCES canvas_frames(id) ON DELETE SET NULL, x REAL NOT NULL, y REAL NOT NULL,
 board_column_id TEXT REFERENCES board_columns(id) ON DELETE RESTRICT, board_position INTEGER CHECK(board_position>=0),
 global_board_column_id TEXT REFERENCES board_columns(id) ON DELETE RESTRICT, global_board_position INTEGER CHECK(global_board_position>=0),
 last_progress_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), cryo_override TEXT NOT NULL DEFAULT 'none' CHECK(cryo_override IN ('none','frozen','thawed')),
 completed_at TEXT, archived_at TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), CHECK((status='completed')=(completed_at IS NOT NULL)),
 CHECK((node_kind='task')=(board_column_id IS NOT NULL) AND (node_kind='task')=(board_position IS NOT NULL) AND (node_kind='task')=(global_board_column_id IS NOT NULL) AND (node_kind='task')=(global_board_position IS NOT NULL))
) STRICT;
CREATE TABLE task_work_streams (
 id TEXT PRIMARY KEY, task_node_id TEXT NOT NULL REFERENCES nodes(id), kind TEXT NOT NULL CHECK(kind IN ('main','batch')), title TEXT NOT NULL, position INTEGER NOT NULL CHECK(position>=0), required INTEGER NOT NULL CHECK(required IN (0,1)), stage TEXT NOT NULL CHECK(stage IN ('clarify','plan','review_plan','coding','review','testing','human_accept','completed')), stage_revision INTEGER NOT NULL DEFAULT 1 CHECK(stage_revision>=1), round_no INTEGER NOT NULL DEFAULT 1 CHECK(round_no>=1), handoff_ready_at TEXT, cancelled_at TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), CHECK(kind!='main' OR required=1)
) STRICT;
CREATE TABLE t3_thread_links (
 id TEXT PRIMARY KEY, stream_id TEXT NOT NULL REFERENCES task_work_streams(id), environment_id TEXT, t3_thread_id TEXT, dispatch_code TEXT, worktree_path TEXT, branch TEXT,
 is_stage_writer INTEGER NOT NULL DEFAULT 0 CHECK(is_stage_writer IN (0,1)), run_status_raw TEXT, latest_run_id TEXT, pending_request_count INTEGER CHECK(pending_request_count>=0),
 pull_requests_json TEXT CHECK(json_valid(pull_requests_json) AND json_type(pull_requests_json)='array' OR pull_requests_json IS NULL), last_summary TEXT, deep_link TEXT, last_synced_at TEXT,
 sync_state TEXT NOT NULL DEFAULT 'unknown' CHECK(sync_state IN ('unknown','dispatching','synced','stage_pending','stale','error')), detached_at TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), CHECK(t3_thread_id IS NOT NULL OR dispatch_code IS NOT NULL)
) STRICT;
CREATE TABLE activity_events (
 id TEXT PRIMARY KEY, node_id TEXT REFERENCES nodes(id) ON DELETE SET NULL, stream_id TEXT REFERENCES task_work_streams(id) ON DELETE SET NULL, thread_link_id TEXT REFERENCES t3_thread_links(id) ON DELETE SET NULL,
 actor_kind TEXT NOT NULL CHECK(actor_kind IN ('human','agent','bridge')), actor_id TEXT NOT NULL, source TEXT NOT NULL, source_event_key TEXT, type TEXT NOT NULL, payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE TABLE stage_history (
 id TEXT PRIMARY KEY, stream_id TEXT NOT NULL REFERENCES task_work_streams(id), round_no INTEGER NOT NULL CHECK(round_no>=1), stage_revision INTEGER NOT NULL CHECK(stage_revision>=1), from_stage TEXT CHECK(from_stage IN ('clarify','plan','review_plan','coding','review','testing','human_accept','completed')), to_stage TEXT NOT NULL CHECK(to_stage IN ('clarify','plan','review_plan','coding','review','testing','human_accept','completed')), action TEXT NOT NULL CHECK(action IN ('entered','passed','returned','accept','batch_ready')), summary TEXT, evidence_json TEXT CHECK(evidence_json IS NULL OR json_valid(evidence_json)), activity_event_id TEXT NOT NULL REFERENCES activity_events(id), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), UNIQUE(stream_id,stage_revision)
) STRICT;
CREATE TABLE node_edges (
 id TEXT PRIMARY KEY, source_node_id TEXT NOT NULL REFERENCES nodes(id), target_node_id TEXT NOT NULL REFERENCES nodes(id), relation TEXT NOT NULL CHECK(relation IN ('merge','split','derive','reference')), is_visual_only INTEGER NOT NULL CHECK(is_visual_only IN (0,1)), activity_event_id TEXT REFERENCES activity_events(id), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), CHECK(source_node_id!=target_node_id), CHECK((relation='reference')=is_visual_only), UNIQUE(source_node_id,target_node_id,relation)
) STRICT;
CREATE TABLE app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL CHECK(json_valid(value_json)), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))) STRICT;
CREATE UNIQUE INDEX main_active ON task_work_streams(task_node_id) WHERE kind='main' AND cancelled_at IS NULL;
CREATE UNIQUE INDEX t3_active_thread ON t3_thread_links(environment_id,t3_thread_id) WHERE t3_thread_id IS NOT NULL AND detached_at IS NULL;
CREATE UNIQUE INDEX t3_dispatch_code ON t3_thread_links(dispatch_code) WHERE dispatch_code IS NOT NULL;
CREATE UNIQUE INDEX t3_active_stage_writer ON t3_thread_links(stream_id) WHERE is_stage_writer=1 AND detached_at IS NULL;
CREATE UNIQUE INDEX event_external ON activity_events(source,source_event_key) WHERE source_event_key IS NOT NULL;
CREATE UNIQUE INDEX unique_merge ON node_edges(source_node_id) WHERE relation='merge' AND is_visual_only=0;
CREATE UNIQUE INDEX unique_derive ON node_edges(target_node_id) WHERE relation='derive' AND is_visual_only=0;
CREATE INDEX column_order ON board_columns(scope,project_id,position);
CREATE INDEX project_board ON nodes(project_id,board_column_id,board_position);
CREATE INDEX global_board ON nodes(global_board_column_id,global_board_position);
CREATE INDEX active_project ON nodes(project_id,archived_at);
CREATE INDEX frame_members ON nodes(canvas_frame_id);
CREATE INDEX canvas_layers ON canvas_frames(project_id,z_index);
CREATE INDEX edges_reverse ON node_edges(target_node_id,relation);
CREATE INDEX stream_replay ON activity_events(stream_id,occurred_at);
CREATE INDEX node_replay ON activity_events(node_id,occurred_at);
INSERT INTO app_settings(key,value_json) VALUES ('navDock','"right"'),('navCollapsed','false'),('theme','"system"');
INSERT INTO board_columns(id,scope,name,subtitle,column_type,bound_stages_json,color_token,position,updated_by) VALUES
 ('global_inbox','global','待澄清','明确目标与边界','backlog','["clarify"]','muted',0,'human'),
 ('global_plan','global','方案中','规划与方案评审','active','["plan","review_plan"]','primary',1,'human'),
 ('global_build','global','执行中','开发、评审与测试','active','["coding","review","testing"]','info',2,'human'),
 ('global_accept','global','待验收','等待人工确认','review','["human_accept"]','warning',3,'human'),
 ('global_done','global','已完成','已通过验收','done','["completed"]','success',4,'human');
PRAGMA user_version=1;

