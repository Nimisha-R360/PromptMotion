-- Bin: a deleted video is kept for 30 days (restorable), then removed for good.
-- deleted_at NULL = a live project; set = in the Bin since then.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS projects_in_bin ON projects (deleted_at) WHERE deleted_at IS NOT NULL;
