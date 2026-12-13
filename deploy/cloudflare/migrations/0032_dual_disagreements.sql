-- Dual Thinking Phase 3: history of disagreements between Henad and Nous,
-- and how the person resolved each one. Additive only. One row per saved
-- question, scoped per account. No winner is ever stored as a verdict: the
-- resolution is the person's own call, in their own words.
CREATE TABLE IF NOT EXISTS dual_disagreements (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    question TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'independent',
    henad_position TEXT NOT NULL,
    nous_position TEXT NOT NULL,
    points_json TEXT,
    crux TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    resolution TEXT,
    resolved_with TEXT,
    conversation_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_dual_disagreements_scope ON dual_disagreements (scope, updated_at);
CREATE INDEX IF NOT EXISTS idx_dual_disagreements_status ON dual_disagreements (scope, status);
