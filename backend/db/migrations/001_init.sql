-- Core schema (PostgreSQL). Replaces the earlier SQLite migrations; existing SQLite data is copied with
-- `npm run db:import-sqlite` (scripts/migrate-sqlite-to-postgres.ts).

CREATE TABLE IF NOT EXISTS projects (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  mode          TEXT NOT NULL CHECK (mode IN ('prompt', 'upload')),
  prompt        TEXT NOT NULL DEFAULT '',
  theme         TEXT NOT NULL DEFAULT 'midnight',
  mood          TEXT NOT NULL DEFAULT 'energetic',
  stage         TEXT NOT NULL DEFAULT 'outline'
                CHECK (stage IN ('outline', 'outline_review', 'designing', 'complete')),
  current_index INTEGER NOT NULL DEFAULT 0,
  source_name   TEXT,
  -- "Start faster" options picked on the start screen (template, audience, slide count, mood, language)
  options       JSONB NOT NULL DEFAULT '{}',
  -- voiceover settings (on/off, Kokoro voice, speed, captions)
  voice         JSONB NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_projects_updated ON projects (updated_at DESC);

CREATE TABLE IF NOT EXISTS slides (
  id          BIGSERIAL PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  idx         INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'review', 'approved')),
  brief       JSONB NOT NULL,              -- outline item (prompt mode) or parsed slide content (upload mode)
  spec        JSONB,                       -- current design (SlideSpec)
  revision    INTEGER NOT NULL DEFAULT 0,
  history     JSONB NOT NULL DEFAULT '[]', -- [{spec, feedback, at}], last 10
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, idx)
);

CREATE TABLE IF NOT EXISTS messages (
  id          BIGSERIAL PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  kind        TEXT NOT NULL DEFAULT 'text',
  content     TEXT NOT NULL,
  meta        JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_messages_project ON messages (project_id, id);

CREATE TABLE IF NOT EXISTS assets (
  id          TEXT PRIMARY KEY,
  seq         BIGSERIAL,                   -- upload order
  project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  mime        TEXT NOT NULL,
  file        TEXT NOT NULL,
  bytes       BIGINT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',    -- original file name
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_assets_project ON assets (project_id, seq);

-- App-wide key/value settings (e.g. which LLM provider the agents use and its API keys).
CREATE TABLE IF NOT EXISTS app_settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
