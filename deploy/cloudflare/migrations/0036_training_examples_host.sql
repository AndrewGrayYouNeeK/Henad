-- Keep Henad and Nous training examples apart. Existing rows were collected
-- as Henad answers, so they stay on Henad. New Nous saves set host = 'nous'.
ALTER TABLE training_examples ADD COLUMN host TEXT NOT NULL DEFAULT 'henad';

CREATE INDEX IF NOT EXISTS idx_training_examples_host ON training_examples (host, label, created_at);
