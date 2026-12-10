-- Voice budget guard: global ElevenLabs spend and finish-what-you-started units.
-- voice_global_usage counts characters actually sent to ElevenLabs in one
-- monthly window (period_key is the window's first day); cached replays are
-- never counted. voice_units records one started unit per unit_id so its
-- balance is checked once and its per-unit ceiling is shared by its segments.
-- voice_plans.plan_id is added by the same migration (existing rows are Plus).

ALTER TABLE voice_plans ADD COLUMN plan_id TEXT NOT NULL DEFAULT 'plus';

CREATE TABLE IF NOT EXISTS voice_global_usage (
    period_key TEXT PRIMARY KEY,
    chars INTEGER NOT NULL DEFAULT 0,
    paid_chars INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

-- One row per monthly window in which usage first crossed the warning
-- threshold; the owner is warned once per window (dashboard + log, and by
-- email to the owner only when the Worker's email path claims it).
CREATE TABLE IF NOT EXISTS voice_budget_alerts (
    period_key TEXT PRIMARY KEY,
    warned_at TEXT NOT NULL,
    chars INTEGER NOT NULL,
    cap INTEGER NOT NULL,
    emailed_at TEXT
);

CREATE TABLE IF NOT EXISTS voice_units (
    unit_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ceiling INTEGER NOT NULL,
    chars INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_voice_units_user ON voice_units(user_id);
