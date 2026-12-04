-- Model usage: one row per model call (cloud and local), with the tokens the provider reported and what it cost.
-- See agents/usage.ts. The local model is recorded too (cost 0) so a chat reply can show its tokens either way.
--
-- project_id is kept as NULL when a project is deleted: the money was spent either way.
-- turn_id groups the calls made for one prompt (a chat message, a redesign …) so the reply can show their sum.

CREATE TABLE IF NOT EXISTS llm_usage (
  id             BIGSERIAL PRIMARY KEY,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  project_id     TEXT REFERENCES projects (id) ON DELETE SET NULL,
  turn_id        TEXT,
  purpose        TEXT NOT NULL,                  -- director · outline · design · narration · memory · key-check
  provider       TEXT NOT NULL,                  -- local · openai · anthropic · groq
  model          TEXT NOT NULL,
  input_tokens   INTEGER NOT NULL DEFAULT 0,     -- all prompt tokens, cached ones included
  cached_tokens  INTEGER NOT NULL DEFAULT 0,     -- the part of input_tokens read from the provider's cache (cheaper)
  output_tokens  INTEGER NOT NULL DEFAULT 0,     -- reasoning tokens included (they are billed as output)
  cost_usd       NUMERIC(12, 6) NOT NULL DEFAULT 0,
  priced         BOOLEAN NOT NULL DEFAULT true   -- false: the model is missing from the price list, cost is an estimate
);

CREATE INDEX IF NOT EXISTS idx_llm_usage_provider ON llm_usage (provider, created_at);
CREATE INDEX IF NOT EXISTS idx_llm_usage_turn ON llm_usage (turn_id) WHERE turn_id IS NOT NULL;
