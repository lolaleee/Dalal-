ALTER TABLE gate_entries ADD COLUMN direction TEXT NOT NULL DEFAULT 'out' CHECK (direction IN ('in', 'out'));
ALTER TABLE gate_entries ADD COLUMN received_from TEXT NOT NULL DEFAULT '';
