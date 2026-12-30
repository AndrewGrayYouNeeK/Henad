-- Hidden command-only bong Easter egg state, per chat identity.
-- remaining is the number of high exchanges still owed after a trigger.
CREATE TABLE IF NOT EXISTS bong_easter (
  scope TEXT PRIMARY KEY,
  high_host TEXT,
  remaining INTEGER NOT NULL DEFAULT 0,
  behavior TEXT,
  last_henad TEXT,
  last_cohost TEXT,
  updated_at TEXT NOT NULL
);
