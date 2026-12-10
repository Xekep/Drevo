ALTER TABLE accounts ADD COLUMN IF NOT EXISTS selected_archive_id text
  REFERENCES archives(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS accounts_selected_archive ON accounts(selected_archive_id)
  WHERE selected_archive_id IS NOT NULL;
