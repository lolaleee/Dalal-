CREATE TABLE entry_voids (
  entry_id TEXT PRIMARY KEY NOT NULL REFERENCES gate_entries(id) ON DELETE RESTRICT,
  replacement_entry_id TEXT NOT NULL UNIQUE REFERENCES gate_entries(id) ON DELETE RESTRICT,
  voided_by_employee_id TEXT NOT NULL,
  voided_by_name TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 1000),
  voided_at INTEGER NOT NULL,
  CHECK (entry_id <> replacement_entry_id)
);
