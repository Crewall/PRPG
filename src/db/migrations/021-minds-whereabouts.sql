-- Minds engine (docs/10 §5.1g): someone not in the scene is nearby (may overhear, may come in) or away, and where.
-- Being in the scene itself stays on scenes.active_npc_ids.
ALTER TABLE character_sheets ADD COLUMN nearby INTEGER NOT NULL DEFAULT 0;
ALTER TABLE character_sheets ADD COLUMN whereabouts TEXT NOT NULL DEFAULT '';
