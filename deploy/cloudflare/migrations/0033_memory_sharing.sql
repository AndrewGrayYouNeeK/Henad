-- Dual Thinking Phase 3: memory sharing controls. Per account, per saved
-- fact: which host may use it (both, henad, nous, or none). fact_key '*'
-- holds the account default for facts without their own row. Additive only;
-- a missing row means "both", which is how memory worked before.
CREATE TABLE IF NOT EXISTS memory_sharing (
    scope TEXT NOT NULL,
    fact_key TEXT NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'both',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scope, fact_key)
);
CREATE INDEX IF NOT EXISTS idx_memory_sharing_scope ON memory_sharing (scope);
