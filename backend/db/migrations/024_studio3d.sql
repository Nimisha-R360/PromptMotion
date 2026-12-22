-- 3D Studio (/3d): a user's 3D designs, built by chatting with the 3D agent.
--   studio3d_designs:  one design; `scene` is the current scene (JSON, see backend/lib/studio3d/scene-types.ts)
--   studio3d_versions: every saved scene, so a design's history is kept (version 1 = the empty scene)
--   studio3d_messages: the design's chat (user prompts and the agent's replies)
CREATE TABLE IF NOT EXISTS studio3d_designs (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  scene       JSONB NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_studio3d_designs_user ON studio3d_designs (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS studio3d_versions (
  id          BIGSERIAL PRIMARY KEY,
  design_id   TEXT NOT NULL REFERENCES studio3d_designs(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL,
  scene       JSONB NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (design_id, version)
);

CREATE TABLE IF NOT EXISTS studio3d_messages (
  id          BIGSERIAL PRIMARY KEY,
  design_id   TEXT NOT NULL REFERENCES studio3d_designs(id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content     TEXT NOT NULL,
  meta        JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_studio3d_messages_design ON studio3d_messages (design_id, id);
