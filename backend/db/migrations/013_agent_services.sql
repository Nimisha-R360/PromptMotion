-- Agent services (agent-service.png): services own prompts, approvals and saving; subagents stay stateless; every
-- model call goes through the gateway; memory lives in its own layer.
--   run_steps           run state: each step's output per job run, so a crash resumes at the step it stopped (7 days)
--   service_locks       short leases so one service run per key works at a time (no queue yet)
--   result_cache        gateway cache: hash(compiled prompt, model, refs, seed) → stored file
--   media_usage         + service, + cached (served from the result cache, nothing paid)
--   character_versions  frozen identity per character version; videos pin a version (@character vN)
--   character_takes     candidate portraits from the character service, until the user picks one (1 day)
--   project_cast        the characters a video uses, pinned to a version
--   project_style       the video's style bible (palette, lens, grade …), shared by every shot
--   scene_shots         the structured shot spec per scene and media kind (compiled into the model's prompt)
--   shot_signals        approved / rejected shot prompts (+ embedding) so similar rejected looks are avoided
--   media_checks        critic / moderation verdicts per generated asset
--   video_outputs       endplay: the final outputs with their reproducibility manifest
--   project_jobs        + kind 'endplay'

CREATE TABLE IF NOT EXISTS run_steps (
  run_id      TEXT NOT NULL,
  step        TEXT NOT NULL,
  project_id  TEXT REFERENCES projects(id) ON DELETE CASCADE,
  output      JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '7 days'),
  PRIMARY KEY (run_id, step)
);
CREATE INDEX IF NOT EXISTS idx_run_steps_expiry ON run_steps (expires_at);

CREATE TABLE IF NOT EXISTS service_locks (
  key         TEXT PRIMARY KEY,
  owner       TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS result_cache (
  key          TEXT PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  model        TEXT NOT NULL,
  provider     TEXT NOT NULL,
  file         TEXT NOT NULL,
  mime         TEXT NOT NULL,
  seconds      REAL,
  seed         BIGINT,
  hits         INTEGER NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_hit_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_result_cache_created ON result_cache (created_at);

ALTER TABLE media_usage ADD COLUMN IF NOT EXISTS service TEXT;
ALTER TABLE media_usage ADD COLUMN IF NOT EXISTS cached BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_media_usage_user_kind ON media_usage (user_id, kind, created_at) WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS character_versions (
  character_id    TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  version         INTEGER NOT NULL CHECK (version > 0),
  identity        TEXT NOT NULL,
  spec            JSONB,
  file            TEXT,
  model           TEXT,
  seed            BIGINT,
  prompt          TEXT,
  prompt_version  TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (character_id, version)
);

CREATE TABLE IF NOT EXISTS character_takes (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  character_id    TEXT REFERENCES characters(id) ON DELETE CASCADE,
  batch_id        TEXT NOT NULL,
  file            TEXT NOT NULL,
  identity        TEXT NOT NULL,
  spec            JSONB NOT NULL,
  name            TEXT NOT NULL DEFAULT '',
  prompt          TEXT NOT NULL,
  prompt_version  TEXT NOT NULL,
  model           TEXT NOT NULL,
  seed            BIGINT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '1 day')
);
CREATE INDEX IF NOT EXISTS idx_character_takes_user ON character_takes (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_character_takes_expiry ON character_takes (expires_at);

CREATE TABLE IF NOT EXISTS project_cast (
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  character_id  TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  version       INTEGER NOT NULL,
  pinned_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, character_id),
  FOREIGN KEY (character_id, version) REFERENCES character_versions(character_id, version) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS project_style (
  project_id      TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  bible           JSONB NOT NULL,
  source          TEXT NOT NULL CHECK (source IN ('llm', 'rule')),
  source_hash     TEXT NOT NULL,
  prompt_version  TEXT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS scene_shots (
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  slide_id        BIGINT NOT NULL REFERENCES slides(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  spec            JSONB NOT NULL,
  source          TEXT NOT NULL CHECK (source IN ('llm', 'rule')),
  prompt_version  TEXT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (slide_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_scene_shots_project ON scene_shots (project_id);

CREATE TABLE IF NOT EXISTS shot_signals (
  id          BIGSERIAL PRIMARY KEY,
  project_id  TEXT REFERENCES projects(id) ON DELETE CASCADE,
  user_id     TEXT REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  outcome     TEXT NOT NULL CHECK (outcome IN ('approved', 'rejected')),
  prompt      TEXT NOT NULL,
  feedback    TEXT,
  embedding   halfvec(384),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_shot_signals_project ON shot_signals (project_id, kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shot_signals_user ON shot_signals (user_id, kind, created_at DESC);

CREATE TABLE IF NOT EXISTS media_checks (
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  asset_ref   TEXT NOT NULL,
  checks      TEXT[] NOT NULL,
  safe        BOOLEAN NOT NULL,
  checked_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, asset_ref)
);

CREATE TABLE IF NOT EXISTS video_outputs (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
  run_id      TEXT NOT NULL,
  format      TEXT NOT NULL CHECK (format IN ('video', 'web')),
  file        TEXT NOT NULL,
  bytes       BIGINT NOT NULL,
  manifest    JSONB NOT NULL,
  continuity  JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_video_outputs_project ON video_outputs (project_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS video_outputs_run ON video_outputs (run_id);

ALTER TABLE project_jobs DROP CONSTRAINT IF EXISTS project_jobs_kind_check;
ALTER TABLE project_jobs ADD CONSTRAINT project_jobs_kind_check CHECK (kind IN ('agent', 'outline', 'slide', 'voice', 'endplay'));
