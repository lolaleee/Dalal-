CREATE TABLE IF NOT EXISTS gate_entries (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('sample', 'site')),
  item TEXT NOT NULL,
  taken_by TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  date_out TEXT NOT NULL,
  expected_return TEXT,
  gate_img TEXT NOT NULL,
  item_img TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  logged_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  returned_on TEXT,
  received_by TEXT,
  returned_img TEXT
);

CREATE INDEX IF NOT EXISTS idx_gate_entries_date_out
  ON gate_entries (date_out DESC, created_at DESC);
