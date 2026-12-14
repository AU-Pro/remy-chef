-- Keep the original target for recovery even if the project is edited later.
ALTER TABLE t3_thread_links ADD COLUMN dispatch_project TEXT;
ALTER TABLE t3_thread_links ADD COLUMN dispatch_base_ref TEXT;
ALTER TABLE t3_thread_links ADD COLUMN last_error TEXT;
ALTER TABLE t3_thread_links ADD COLUMN awaiting_report INTEGER NOT NULL DEFAULT 1 CHECK(awaiting_report IN (0,1));
CREATE INDEX active_task_streams ON task_work_streams(task_node_id,position) WHERE cancelled_at IS NULL;
PRAGMA user_version=4;
