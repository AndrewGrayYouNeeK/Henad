-- Out-of-allowance playful replies. When an account has used up its Henad voice,
-- its next two voice replies are playful (the first is dog barks, the second a
-- short two-host skit); after that voice stays locked. One row per reply (unit_id)
-- per allowance period (period_key: the plan's period end, or "trial" for the
-- one-time free trial). step 0 is the barks, step 1 the skit; skit is which of the
-- bundled skits was picked. Nothing here calls the voice service or spends
-- allowance.

CREATE TABLE IF NOT EXISTS voice_degraded_units (
    user_id TEXT NOT NULL,
    unit_id TEXT NOT NULL,
    period_key TEXT NOT NULL,
    step INTEGER NOT NULL,
    skit INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, unit_id)
);

CREATE INDEX IF NOT EXISTS idx_voice_degraded_period ON voice_degraded_units(user_id, period_key);
