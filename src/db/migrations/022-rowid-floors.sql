-- Snapshots remember "everything after row N was written later" (snapshotStore.ts). That only holds while a row number
-- is never used twice, so the highest number ever deleted is kept, and new rows go above it: with every round's
-- snapshot kept for good, another story's undone rows must not hand their numbers to this one.
CREATE TABLE rowid_floors (
  name  TEXT PRIMARY KEY,
  floor INTEGER NOT NULL DEFAULT 0
);
INSERT INTO rowid_floors (name, floor) VALUES ('agent_messages', 0), ('variable_changes', 0);
CREATE TRIGGER agent_messages_floor AFTER DELETE ON agent_messages BEGIN
  UPDATE rowid_floors SET floor = old.rowid WHERE name = 'agent_messages' AND floor < old.rowid;
END;
CREATE TRIGGER variable_changes_floor AFTER DELETE ON variable_changes BEGIN
  UPDATE rowid_floors SET floor = old.rowid WHERE name = 'variable_changes' AND floor < old.rowid;
END;
