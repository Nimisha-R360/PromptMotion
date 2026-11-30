-- Director agent memory (see agents/memory/README.md for the design).
--
--   short-term : agent_memory          recent message window (versioned) + rolling summary of older messages
--   long-term  : memories              typed, keyed facts / preferences / constraints (+ pgvector embedding)
--                memory_signals        approve / reject counts per component (learned without an LLM)
--   audit      : memory_events         append-only log of every memory change
--   outbox     : memory_jobs           post-turn memory work, written in the same transaction as the turn
--
-- There are no user accounts yet: `user_id` columns stay NULL and every memory is project-scoped. When accounts
-- arrive, user-scoped memories (scope = 'user') use the same tables and indexes.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS agent_memory (
  project_id       TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  messages         JSONB NOT NULL DEFAULT '[]',   -- Strands MessageData[], already windowed
  summary          TEXT NOT NULL DEFAULT '',      -- rolling summary of messages that left the window
  summarized_count INTEGER NOT NULL DEFAULT 0,    -- how many messages the summary covers
  version          INTEGER NOT NULL DEFAULT 0,    -- optimistic concurrency for the window
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memories (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           TEXT,                         -- NULL until user accounts exist
  project_id        TEXT REFERENCES projects (id) ON DELETE CASCADE,
  scope             TEXT NOT NULL CHECK (scope IN ('project', 'user')),
  kind              TEXT NOT NULL CHECK (kind IN ('preference', 'constraint', 'decision', 'fact', 'avoid')),
  key               TEXT NOT NULL,                -- namespaced, one live value per key (e.g. style.motion.energy)
  content           TEXT NOT NULL,
  confidence        REAL NOT NULL DEFAULT 0.7 CHECK (confidence >= 0 AND confidence <= 1),
  source            TEXT NOT NULL CHECK (source IN ('explicit', 'extracted', 'signal')),
  source_message_id BIGINT,
  embedding         halfvec(384),                 -- filled in the background; NULL until then
  content_tsv       TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED,
  hits              INTEGER NOT NULL DEFAULT 0,
  last_used_at      TIMESTAMPTZ,
  version           INTEGER NOT NULL DEFAULT 1,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((scope = 'project' AND project_id IS NOT NULL) OR (scope = 'user' AND user_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS memories_scope_key ON memories (scope, COALESCE(user_id, ''), COALESCE(project_id, ''), key);
CREATE INDEX IF NOT EXISTS memories_project ON memories (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS memories_user ON memories (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS memories_tsv ON memories USING gin (content_tsv);
-- used once a scope holds many memories; small scopes are scanned exactly after the project/user filter
CREATE INDEX IF NOT EXISTS memories_embedding ON memories USING hnsw (embedding halfvec_cosine_ops);

CREATE TABLE IF NOT EXISTS memory_signals (
  project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  user_id      TEXT,
  component_id TEXT NOT NULL,
  approved     INTEGER NOT NULL DEFAULT 0,
  rejected     INTEGER NOT NULL DEFAULT 0,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, component_id)
);
CREATE INDEX IF NOT EXISTS memory_signals_user ON memory_signals (user_id, component_id) WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS memory_events (
  id          BIGSERIAL PRIMARY KEY,
  memory_id   UUID NOT NULL,
  project_id  TEXT REFERENCES projects (id) ON DELETE CASCADE,
  user_id     TEXT,
  op          TEXT NOT NULL CHECK (op IN ('create', 'update', 'delete')),
  before      JSONB,
  after       JSONB,
  actor       TEXT NOT NULL,                      -- explicit | extractor | user | system
  turn_id     TEXT,
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS memory_events_memory ON memory_events (memory_id, at);
CREATE INDEX IF NOT EXISTS memory_events_project ON memory_events (project_id, at);

CREATE TABLE IF NOT EXISTS memory_jobs (
  id          BIGSERIAL PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  turn_id     TEXT NOT NULL UNIQUE,               -- idempotency key
  payload     JSONB NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  run_after   TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at  TIMESTAMPTZ,
  last_error  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS memory_jobs_open ON memory_jobs (project_id, id) WHERE status IN ('pending', 'running');
CREATE INDEX IF NOT EXISTS memory_jobs_done ON memory_jobs (updated_at) WHERE status IN ('done', 'failed');
