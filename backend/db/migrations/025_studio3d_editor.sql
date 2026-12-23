-- 3D Studio editor: autosaved edits, and the user's own media (uploads, and what Kie.ai makes).
--   studio3d_designs.rev:  goes up with every save (autosaves too), so a save made from an older copy is refused
--   studio3d_media:        a user's pictures, clips and 3D models. A row with status 'running' is a Kie.ai job; its task
--                          id is kept, so a server restart picks the job up again instead of losing what was paid for.
ALTER TABLE studio3d_designs ADD COLUMN IF NOT EXISTS rev INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS studio3d_media (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  design_id   TEXT REFERENCES studio3d_designs(id) ON DELETE SET NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('image', 'video', 'model')),
  source      TEXT NOT NULL CHECK (source IN ('upload', 'texture', 'model', 'video', 'cinematic')),
  name        TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
  stage       TEXT,
  error       TEXT,
  prompt      TEXT,
  model       TEXT,
  options     JSONB NOT NULL DEFAULT '{}',   -- what was asked for (models, clip length, detail)
  task_id     TEXT,                          -- the Kie.ai task running now
  step        TEXT,                          -- which task that is: image | model | video
  credits     NUMERIC(12, 4),                -- the estimate while running, then what was charged
  spent       NUMERIC(12, 4) NOT NULL DEFAULT 0, -- charged by the steps already finished
  target      TEXT,                          -- the scene object it is for
  applied     BOOLEAN NOT NULL DEFAULT false,
  file        TEXT,                          -- path inside DATA_DIR/studio3d
  source_file TEXT,                          -- the picture a 3D model or a cinematic starts from
  mime        TEXT,
  bytes       BIGINT NOT NULL DEFAULT 0,
  size        JSONB,                         -- 3D models: [width, height, depth] in metres
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_studio3d_media_user ON studio3d_media (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_studio3d_media_running ON studio3d_media (status) WHERE status = 'running';
