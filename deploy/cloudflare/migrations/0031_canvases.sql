-- Canvas: per-account documents and code that Henad and Nous can revise
-- side by side with the chat. Additive: two new tables only. Daily revise
-- counts reuse ai_usage (scope canvas:<scope>).

CREATE TABLE IF NOT EXISTS canvases (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    title TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'doc',
    language TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    thread_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_canvases_scope_updated
    ON canvases (scope, updated_at DESC);

CREATE TABLE IF NOT EXISTS canvas_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    canvas_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    content TEXT NOT NULL,
    author TEXT NOT NULL DEFAULT 'you',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_canvas_versions_canvas
    ON canvas_versions (canvas_id, id DESC);
