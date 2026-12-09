-- Phase 1 · shots and takes (AgentDesign/05 · Data model, 13 · Rollout).
--   scenes          a project's scenes; kind 'motion' = today's slide (one per slide, kept in step by lib/data/shots.ts)
--   shots           one shot to generate: raw prompt → expanded spec (ShotSpec v2) → compiled prompt; text or frames
--                   (video), text or edit (image)
--   takes           every generated result of a shot; never overwritten (regenerate adds takes, the user chooses one)
--   timeline_items  the project's timeline as rows (motion scenes now; takes are placed on it in Phase 3)
-- Backfill: every slide gets a motion scene and a timeline item; a slide with a generated image / clip gets a shot with
-- that one take (chosen; approved when the slide is).

CREATE TABLE IF NOT EXISTS scenes (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  title       TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL CHECK (kind IN ('shots', 'motion')),
  slide_id    BIGINT UNIQUE REFERENCES slides (id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_scenes_project ON scenes (project_id, position);

CREATE TABLE IF NOT EXISTS shots (
  id                   TEXT PRIMARY KEY,
  project_id           TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  scene_id             TEXT REFERENCES scenes (id) ON DELETE SET NULL,
  position             INTEGER NOT NULL,
  media_kind           TEXT NOT NULL CHECK (media_kind IN ('image', 'video')),
  mode                 TEXT NOT NULL CHECK (mode IN ('text', 'frames', 'edit', 'ingredients', 'extend', 'jump')),
  raw_prompt           TEXT NOT NULL DEFAULT '',
  exact                BOOLEAN NOT NULL DEFAULT false,       -- "use my prompt exactly": no expansion
  spec                 JSONB,                                -- ShotSpec v2
  spec_source          TEXT CHECK (spec_source IN ('llm', 'rule', 'user')),
  spec_prompt_version  TEXT,
  compiled_prompt      TEXT,
  first_frame          TEXT,                                 -- "asset:ID" (frames: the first frame; edit: the picture)
  last_frame           TEXT,
  seconds              NUMERIC,
  aspect               TEXT NOT NULL DEFAULT '16:9',
  model                TEXT,                                 -- NULL = the project's model for this media kind
  quality              TEXT NOT NULL DEFAULT 'fast' CHECK (quality IN ('fast', 'quality')),
  status               TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'queued', 'generating', 'review', 'approved', 'failed')),
  chosen_take_id       TEXT,
  rejected_credits     NUMERIC NOT NULL DEFAULT 0,             -- what takes the critic rejected cost
  last_error           TEXT,
  job_id               TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at           TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_shots_project ON shots (project_id, position) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS takes (
  id               TEXT PRIMARY KEY,
  shot_id          TEXT NOT NULL REFERENCES shots (id) ON DELETE CASCADE,
  project_id       TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  asset_ref        TEXT NOT NULL,
  mime             TEXT,
  seed             INTEGER,
  provider         TEXT,
  model            TEXT,
  seconds          NUMERIC,
  request          JSONB,                                    -- exactly what was sent (prompt, frames, aspect, seed …)
  compiler_version TEXT,
  prompt_versions  JSONB,
  critic           JSONB,                                    -- {profile, checks, safe, attempts}
  credits          NUMERIC NOT NULL DEFAULT 0,               -- what it cost (kie.ai's figure when it reports one)
  credits_estimated BOOLEAN NOT NULL DEFAULT false,
  job_id           TEXT,
  idempotency_key  TEXT UNIQUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at       TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_takes_shot ON takes (shot_id, created_at);

CREATE TABLE IF NOT EXISTS timeline_items (
  id             TEXT PRIMARY KEY,
  project_id     TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  position       INTEGER NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('take', 'motion_scene', 'gap')),
  take_id        TEXT REFERENCES takes (id) ON DELETE CASCADE,
  scene_id       TEXT REFERENCES scenes (id) ON DELETE CASCADE,
  in_s           NUMERIC,
  out_s          NUMERIC,
  transition_in  TEXT,
  volume         NUMERIC NOT NULL DEFAULT 1,
  muted          BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (scene_id)
);
CREATE INDEX IF NOT EXISTS idx_timeline_items_project ON timeline_items (project_id, position);

-- ───────────── backfill from slides ─────────────

INSERT INTO scenes (id, project_id, position, title, kind, slide_id)
SELECT 'sc_' || s.id, s.project_id, s.idx, left(coalesce(s.spec->>'title', s.brief->>'title', ''), 200), 'motion', s.id
  FROM slides s
ON CONFLICT DO NOTHING;

INSERT INTO timeline_items (id, project_id, position, kind, scene_id)
SELECT 'ti_' || sc.slide_id, sc.project_id, sc.position, 'motion_scene', sc.id
  FROM scenes sc WHERE sc.kind = 'motion'
ON CONFLICT DO NOTHING;

-- a slide's generated image / clip (brief.shot) → a shot with that one take
INSERT INTO shots (id, project_id, scene_id, position, media_kind, mode, raw_prompt, exact, compiled_prompt, model, status, chosen_take_id, spec_source)
SELECT 'sh_' || s.id, s.project_id, 'sc_' || s.id,
       row_number() OVER (PARTITION BY s.project_id ORDER BY s.idx) - 1,
       s.brief->'shot'->>'kind', 'text', coalesce(s.brief->'shot'->>'prompt', ''), true, s.brief->'shot'->>'prompt',
       s.brief->'shot'->>'model', CASE WHEN s.status = 'approved' THEN 'approved' ELSE 'review' END, 'tk_' || s.id, 'user'
  FROM slides s
 WHERE s.brief->'shot'->>'ref' LIKE 'asset:%' AND s.brief->'shot'->>'kind' IN ('image', 'video')
ON CONFLICT DO NOTHING;

INSERT INTO takes (id, shot_id, project_id, asset_ref, provider, model, request, compiler_version, prompt_versions, credits, credits_estimated)
SELECT 'tk_' || s.id, 'sh_' || s.id, s.project_id, s.brief->'shot'->>'ref', s.brief->'shot'->>'provider', s.brief->'shot'->>'model',
       jsonb_build_object('prompt', s.brief->'shot'->>'prompt'), 'compiler@1',
       jsonb_build_object('shot', s.brief->'shot'->>'promptVersion'), 0, true
  FROM slides s
 WHERE s.brief->'shot'->>'ref' LIKE 'asset:%' AND s.brief->'shot'->>'kind' IN ('image', 'video')
ON CONFLICT DO NOTHING;
