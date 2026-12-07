-- Image / video generations on Kie.ai, for the admin console: one row per generation attempt, with the Kie.ai credits
-- it consumed (reported by Kie when the task finishes).
CREATE TABLE IF NOT EXISTS media_usage (
  id          BIGSERIAL PRIMARY KEY,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind        TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  provider    TEXT NOT NULL,                 -- kie
  model       TEXT NOT NULL,                 -- the app's model id (e.g. veo-3.1)
  task_id     TEXT,                          -- Kie's task id (null when the request was refused before a task existed)
  status      TEXT NOT NULL CHECK (status IN ('success', 'failed', 'cancelled')),
  credits     NUMERIC(12, 4) NOT NULL DEFAULT 0,
  seconds     REAL,                          -- clip length (video)
  elapsed_ms  INTEGER NOT NULL DEFAULT 0,
  error       TEXT
);
CREATE INDEX IF NOT EXISTS idx_media_usage_created ON media_usage (created_at);
