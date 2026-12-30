-- Owner-only Nous adult mode. Off until the owner confirms he is 18+ and
-- turns the switch on. Adult training examples live in their own table so
-- they never mix into the regular Henad / Nous LoRA exports.

CREATE TABLE IF NOT EXISTS nous_adult_examples (
    id TEXT PRIMARY KEY,
    messages TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual',
    label TEXT NOT NULL DEFAULT 'good',
    tags TEXT NOT NULL DEFAULT '[]',
    pair_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nous_adult_examples_label ON nous_adult_examples (label, created_at);
