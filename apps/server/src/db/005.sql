ALTER TABLE projects ADD COLUMN description TEXT;
ALTER TABLE t3_thread_links ADD COLUMN dispatch_worktree INTEGER NOT NULL DEFAULT 1 CHECK(dispatch_worktree IN (0,1));
ALTER TABLE t3_thread_links ADD COLUMN dispatch_branch TEXT;
ALTER TABLE t3_thread_links ADD COLUMN dispatch_directory TEXT;
-- Before v5 dispatch_project was either a path or an ID. Keep it intact for recovery.
UPDATE t3_thread_links SET dispatch_directory=dispatch_project WHERE dispatch_project LIKE '/%';
PRAGMA user_version=5;
