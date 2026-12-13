-- Deep research reports (multi-step web search -> cited report), one row per
-- report, per account scope. Additive: a new table only. Daily counts reuse
-- ai_usage (scope research:<scope>); monthly counts read this table.

CREATE TABLE IF NOT EXISTS research_reports (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    question TEXT NOT NULL,
    markdown TEXT NOT NULL,
    sources_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_research_reports_scope_created
    ON research_reports (scope, created_at DESC);
