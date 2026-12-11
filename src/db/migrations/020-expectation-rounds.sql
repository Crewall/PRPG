-- Expectations v2 (docs/11 §5.11): a horizon counts the rounds its owner took part in, not the story's rounds.
ALTER TABLE thoughts ADD COLUMN open_rounds INTEGER NOT NULL DEFAULT 0;
