CREATE TABLE entry_corrections (
  id TEXT PRIMARY KEY NOT NULL,
  entry_id TEXT NOT NULL REFERENCES gate_entries(id) ON DELETE RESTRICT,
  employee_id TEXT NOT NULL,
  employee_name TEXT NOT NULL,
  note TEXT NOT NULL CHECK (length(trim(note)) BETWEEN 1 AND 2000),
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_entry_corrections_entry_created
  ON entry_corrections (entry_id, created_at);
