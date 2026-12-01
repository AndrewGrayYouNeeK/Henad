-- Dual Thinking (Collaborative / Debate): one row per run, every protocol
-- message, and the "which landed?" votes used to retune the divergence
-- threshold. meta_json holds which model actually answered (owner-only).
CREATE TABLE IF NOT EXISTS dual_conversations (
    id TEXT PRIMARY KEY,
    thread_id TEXT,
    scope TEXT NOT NULL,
    mode TEXT NOT NULL,
    d_initial REAL,
    d_final REAL,
    rounds INTEGER NOT NULL DEFAULT 0,
    outcome TEXT,
    consensus INTEGER,
    stopped_because TEXT,
    synthesis_json TEXT,
    synthesis_meta_json TEXT,
    cost_neurons INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dual_conversations_scope ON dual_conversations (scope, created_at);

CREATE TABLE IF NOT EXISTS dual_messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    round INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    speaker TEXT NOT NULL,
    type TEXT NOT NULL,
    reply_to TEXT,
    text TEXT NOT NULL,
    stance TEXT,
    payload_json TEXT,
    meta_json TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dual_messages_conversation ON dual_messages (conversation_id, seq);

CREATE TABLE IF NOT EXISTS dual_feedback (
    conversation_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    pick TEXT NOT NULL,
    d_initial REAL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (conversation_id, scope)
);

-- First takes are locked once written.
CREATE TRIGGER IF NOT EXISTS dual_initial_locked
BEFORE UPDATE ON dual_messages
WHEN OLD.type = 'INITIAL_ANALYSIS'
BEGIN
    SELECT RAISE(ABORT, 'initial analysis is locked');
END;
