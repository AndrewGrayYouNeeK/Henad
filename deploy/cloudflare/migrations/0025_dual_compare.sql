-- Compare-both-answers cache: one cheap text call per distinct pair of
-- answers per account, then served from here. No audio, no extra model cost.
CREATE TABLE IF NOT EXISTS dual_compare_cache (
    cache_key TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dual_compare_cache_scope ON dual_compare_cache (scope, created_at);
