-- Phase 0 foundations (AgentDesign/13-rollout-plan.md): ownership, confirm tokens, generic jobs with checkpoints and
-- spend caps, and the event log the SSE stream replays from.

-- ───────────── ownership ─────────────
-- Every NEW project and film has an owner. NOT VALID: the check applies to rows inserted or updated from now on; the
-- few made before accounts existed stay unowned until a signed-in user claims them (POST /api/auth/claim).
ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_user_id_fkey;
ALTER TABLE projects ADD CONSTRAINT projects_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_owner_required;
ALTER TABLE projects ADD CONSTRAINT projects_owner_required CHECK (user_id IS NOT NULL) NOT VALID;

ALTER TABLE films ADD COLUMN IF NOT EXISTS user_id TEXT REFERENCES users(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_films_user ON films (user_id, updated_at DESC);
ALTER TABLE films DROP CONSTRAINT IF EXISTS films_owner_required;
ALTER TABLE films ADD CONSTRAINT films_owner_required CHECK (user_id IS NOT NULL) NOT VALID;

-- ───────────── confirm tokens (human in the loop) ─────────────
-- A paid or destructive action the agent proposes is not run: it becomes a single-use token shown as a confirm card
-- (with the cost estimate). Only the user's Confirm button (POST /api/projects/:id/confirm/:token) runs it.
CREATE TABLE IF NOT EXISTS confirmations (
  token       TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     TEXT REFERENCES users(id) ON DELETE CASCADE,
  action      TEXT NOT NULL,
  args        JSONB NOT NULL DEFAULT '{}'::jsonb,
  summary     TEXT NOT NULL,
  estimate    NUMERIC,             -- kie.ai credits (NULL: free, e.g. a deletion)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_confirmations_project ON confirmations (project_id, created_at DESC);

-- ───────────── generic jobs ─────────────
-- Any long action, with or without a project: queued → running → done | failed | cancelled.
--   claim        SELECT … FOR UPDATE SKIP LOCKED, oldest first, round robin across users
--   heartbeat    every 10 s; a running job silent for 60 s is re-queued (attempt + 1), up to max_attempts
--   job tree     parent_id: a parent waits for its children (status 'waiting')
--   limits       max_credits (spend cap), deadline_at, max_steps
--   idempotency  idempotency_key: enqueueing the same request twice returns the first job
CREATE TABLE IF NOT EXISTS jobs (
  id               TEXT PRIMARY KEY,
  kind             TEXT NOT NULL,
  user_id          TEXT REFERENCES users(id) ON DELETE CASCADE,
  project_id       TEXT REFERENCES projects(id) ON DELETE CASCADE,
  parent_id        TEXT REFERENCES jobs(id) ON DELETE CASCADE,
  status           TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting', 'done', 'failed', 'cancelled')),
  label            TEXT,
  input            JSONB NOT NULL DEFAULT '{}'::jsonb,
  result           JSONB,
  error            TEXT,
  retryable        BOOLEAN NOT NULL DEFAULT false,
  attempt          INT NOT NULL DEFAULT 0,
  max_attempts     INT NOT NULL DEFAULT 3,
  cancel_requested BOOLEAN NOT NULL DEFAULT false,
  max_credits      NUMERIC,
  spent_credits    NUMERIC NOT NULL DEFAULT 0,
  max_steps        INT NOT NULL DEFAULT 200,
  deadline_at      TIMESTAMPTZ,
  idempotency_key  TEXT UNIQUE,
  worker           TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at       TIMESTAMPTZ,
  heartbeat_at     TIMESTAMPTZ,
  finished_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_jobs_queue ON jobs (created_at) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS idx_jobs_running ON jobs (heartbeat_at) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS idx_jobs_project ON jobs (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_parent ON jobs (parent_id);

-- One row per finished step of a job (ctx.checkpoint): a re-run skips it and reuses the output, so a step that paid
-- for something never pays again. A paid step stores what it cost.
CREATE TABLE IF NOT EXISTS job_steps (
  job_id      TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  step        TEXT NOT NULL,
  output      JSONB,
  credits     NUMERIC NOT NULL DEFAULT 0,
  attempt     INT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, step)
);

-- ───────────── event log (SSE replay) ─────────────
-- GET /api/projects/:id/events streams these; a client that reconnects with Last-Event-ID gets what it missed.
-- Kept for an hour.
CREATE TABLE IF NOT EXISTS job_events (
  id          BIGSERIAL PRIMARY KEY,
  project_id  TEXT REFERENCES projects(id) ON DELETE CASCADE,
  user_id     TEXT REFERENCES users(id) ON DELETE CASCADE,
  job_id      TEXT,
  type        TEXT NOT NULL,
  data        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_job_events_project ON job_events (project_id, id);
CREATE INDEX IF NOT EXISTS idx_job_events_created ON job_events (created_at);
