-- Admin console · Agents tab: a trace of every agent call and step, and which agent each model call belongs to.
--   agent_events   one row per traced call or step (agents/trace.ts): status, provider / model, duration, detail
--   llm_usage      + agent
--   media_usage    + agent

CREATE TABLE IF NOT EXISTS agent_events (
  id          BIGSERIAL PRIMARY KEY,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  agent       TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('llm', 'vision', 'media', 'step')),
  status      TEXT NOT NULL CHECK (status IN ('ok', 'error', 'cancelled')),
  project_id  TEXT,
  user_id     TEXT,
  provider    TEXT,
  model       TEXT,
  ms          INTEGER NOT NULL DEFAULT 0,
  detail      TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_events_created ON agent_events (created_at);
CREATE INDEX IF NOT EXISTS idx_agent_events_agent ON agent_events (agent, created_at);

ALTER TABLE llm_usage ADD COLUMN IF NOT EXISTS agent TEXT;
CREATE INDEX IF NOT EXISTS idx_llm_usage_agent ON llm_usage (agent, created_at) WHERE agent IS NOT NULL;

ALTER TABLE media_usage ADD COLUMN IF NOT EXISTS agent TEXT;
CREATE INDEX IF NOT EXISTS idx_media_usage_agent ON media_usage (agent, created_at) WHERE agent IS NOT NULL;
