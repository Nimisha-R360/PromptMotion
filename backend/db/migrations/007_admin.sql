-- Admin console: the model catalog (agents' language models, image and video models, with prices) and token limits.
-- Admins change these at runtime (no deploy): the app reads them on every request (short cache).

CREATE TABLE IF NOT EXISTS ai_models (
  id            TEXT PRIMARY KEY,                       -- "<kind>:<provider>:<model_id>"
  kind          TEXT NOT NULL CHECK (kind IN ('llm', 'image', 'video')),
  provider      TEXT NOT NULL,                          -- anthropic · openai · groq · google · kling · elevenlabs …
  model_id      TEXT NOT NULL,                          -- the id the provider's API uses (image / video: the app's id)
  name          TEXT NOT NULL,                          -- shown in the pickers
  enabled       BOOLEAN NOT NULL DEFAULT true,          -- off: hidden from the pickers, and an agent call on it is refused
  input_price   NUMERIC(12, 4),                         -- USD per 1M tokens (language models; NULL: not priced)
  cached_price  NUMERIC(12, 4),
  output_price  NUMERIC(12, 4),
  sort          INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, provider, model_id)
);

-- A cap on tokens per day or per month: for all models, one provider, or one model. Checked before every model call.
CREATE TABLE IF NOT EXISTS token_limits (
  id          BIGSERIAL PRIMARY KEY,
  scope       TEXT NOT NULL CHECK (scope IN ('global', 'provider', 'model')),
  target      TEXT,                                     -- provider or model id (NULL for global)
  period      TEXT NOT NULL CHECK (period IN ('day', 'month')),
  max_tokens  BIGINT NOT NULL CHECK (max_tokens > 0),
  enabled     BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((scope = 'global') = (target IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS token_limits_one_per_target ON token_limits (scope, COALESCE(target, ''), period);

-- the admin dashboard sums usage by day
CREATE INDEX IF NOT EXISTS idx_llm_usage_created ON llm_usage (created_at);

-- the models the app shipped with (prices from the providers' pricing pages; NULL = enter it in the admin console)
INSERT INTO ai_models (id, kind, provider, model_id, name, input_price, cached_price, output_price, sort) VALUES
  ('llm:anthropic:claude-opus-5-5',          'llm', 'anthropic', 'claude-opus-5-5',          'Claude Opus 5.5',   NULL, NULL, NULL, 10),
  ('llm:anthropic:claude-sonnet-5-5',        'llm', 'anthropic', 'claude-sonnet-5-5',        'Claude Sonnet 5.5', NULL, NULL, NULL, 11),
  ('llm:anthropic:claude-haiku-5-5',         'llm', 'anthropic', 'claude-haiku-5-5',         'Claude Haiku 5.5',  NULL, NULL, NULL, 12),
  ('llm:openai:gpt-5',                       'llm', 'openai',    'gpt-5',                    'GPT-5',             1.25, 0.125, 10,  20),
  ('llm:openai:gpt-5-mini',                  'llm', 'openai',    'gpt-5-mini',               'GPT-5 mini',        0.25, 0.025, 2,   21),
  ('llm:groq:openai/gpt-oss-120b',           'llm', 'groq',      'openai/gpt-oss-120b',      'GPT-OSS 120B',      NULL, NULL, NULL, 30),
  ('llm:groq:llama-3.3-70b-versatile',       'llm', 'groq',      'llama-3.3-70b-versatile',  'Llama 3.3 70B',     NULL, NULL, NULL, 31),
  ('image:kling:kling-4.0',                  'image', 'kling',      'kling-4.0',             'Kling 4.0',             NULL, NULL, NULL, 1),
  ('image:elevenlabs:elevenlabs-v4',         'image', 'elevenlabs', 'elevenlabs-v4',         'ElevenLabs V4',         NULL, NULL, NULL, 2),
  ('image:google:gemini-omni-1.2-flash',     'image', 'google',     'gemini-omni-1.2-flash', 'Gemini Omni 1.2 Flash', NULL, NULL, NULL, 3),
  ('image:google:veo-3.1',                   'image', 'google',     'veo-3.1',               'Veo 3.1',               NULL, NULL, NULL, 4),
  ('image:kling:kling-4.0-flash',            'image', 'kling',      'kling-4.0-flash',       'Kling 4.0 Flash',       NULL, NULL, NULL, 5),
  ('image:google:veo-3',                     'image', 'google',     'veo-3',                 'Veo 3',                 NULL, NULL, NULL, 6),
  ('image:google:nano-banana-2.1',           'image', 'google',     'nano-banana-2.1',       'Nano Banana 2.1',       NULL, NULL, NULL, 7),
  ('image:google:nano-banana-2-lite',        'image', 'google',     'nano-banana-2-lite',    'Nano Banana 2 Lite',    NULL, NULL, NULL, 8),
  ('image:google:nano-banana-2',             'image', 'google',     'nano-banana-2',         'Nano Banana 2',         NULL, NULL, NULL, 9),
  ('video:kling:kling-4.0',                  'video', 'kling',      'kling-4.0',             'Kling 4.0',             NULL, NULL, NULL, 1),
  ('video:elevenlabs:elevenlabs-v4',         'video', 'elevenlabs', 'elevenlabs-v4',         'ElevenLabs V4',         NULL, NULL, NULL, 2),
  ('video:google:gemini-omni-1.2-flash',     'video', 'google',     'gemini-omni-1.2-flash', 'Gemini Omni 1.2 Flash', NULL, NULL, NULL, 3),
  ('video:google:veo-3.1',                   'video', 'google',     'veo-3.1',               'Veo 3.1',               NULL, NULL, NULL, 4),
  ('video:kling:kling-4.0-flash',            'video', 'kling',      'kling-4.0-flash',       'Kling 4.0 Flash',       NULL, NULL, NULL, 5),
  ('video:google:veo-3',                     'video', 'google',     'veo-3',                 'Veo 3',                 NULL, NULL, NULL, 6)
ON CONFLICT (id) DO NOTHING;
