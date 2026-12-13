-- Projects (folders for chats with their own instructions and reference files)
-- and per-user custom instructions. Strictly additive: new tables only, so
-- existing chat_threads / chat_messages / user_memory rows are untouched and the
-- shared durable_memory table (0028) stays separate. Every row carries the
-- caller's memory scope (user:<id>), so data never crosses accounts.

CREATE TABLE IF NOT EXISTS chat_projects (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    name TEXT NOT NULL,
    instructions TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_projects_scope_updated
    ON chat_projects (scope, updated_at DESC);

CREATE TABLE IF NOT EXISTS chat_project_files (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    name TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_project_files_project
    ON chat_project_files (project_id, created_at ASC);

-- One project per chat. A link table (instead of a new chat_threads column)
-- keeps the migration additive and lets a chat leave a project cleanly.
CREATE TABLE IF NOT EXISTS chat_thread_projects (
    thread_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    assigned_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_thread_projects_project
    ON chat_thread_projects (scope, project_id);

CREATE TABLE IF NOT EXISTS user_instructions (
    scope TEXT PRIMARY KEY,
    about TEXT NOT NULL DEFAULT '',
    style TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
);
