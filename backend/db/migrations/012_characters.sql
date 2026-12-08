-- Reusable characters (like Google Flow's ingredients): a user creates a character once (name, look, reference image)
-- and keeps it in their character library, to be reused across videos (the image agent will use them later).
--   characters: owned by a user; the reference image is a PNG under DATA_DIR/characters/
CREATE TABLE IF NOT EXISTS characters (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  file         TEXT,                          -- reference image (PNG), null until one is uploaded or generated
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_characters_user ON characters (user_id, created_at);
