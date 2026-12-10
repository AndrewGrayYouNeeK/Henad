-- ElevenLabs account quota: one stored snapshot from the daily (or
-- owner-triggered) GET /v1/user/subscription check, plus one warning row
-- per kind per monthly window so the owner is warned only once a month.
CREATE TABLE IF NOT EXISTS voice_elevenlabs_quota (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    status TEXT NOT NULL,
    character_count INTEGER,
    character_limit INTEGER,
    tier TEXT,
    next_reset TEXT,
    checked_at TEXT,
    detail TEXT
);

CREATE TABLE IF NOT EXISTS voice_quota_alerts (
    period_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    warned_at TEXT NOT NULL,
    emailed_at TEXT,
    PRIMARY KEY (period_key, kind)
);
