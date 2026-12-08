-- AI films: a script becomes a shot list, each character/product gets a look (picture), each shot a first frame
-- (picture) and a clip (video), made by image/video models on kie.ai; then the clips are joined with a narration.

CREATE TABLE IF NOT EXISTS films (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  -- what the writer typed: an idea or a full script
  brief       TEXT NOT NULL DEFAULT '',
  -- the look of every picture and clip (lib/film/types.ts FILM_STYLES)
  style       TEXT NOT NULL DEFAULT 'cartoon3d',
  aspect      TEXT NOT NULL DEFAULT '16:9' CHECK (aspect IN ('16:9', '9:16')),
  -- models and voice chosen for this film (FilmSettings)
  settings    JSONB NOT NULL DEFAULT '{}',
  -- the shot list: { characters: [...], shots: [...] } (FilmPlan); NULL until written
  plan        JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_films_updated ON films (updated_at DESC);

-- Everything made or uploaded for a film: a character's look, a shot's first frame, a shot's clip, a shot's voice.
-- Several versions per target; the chosen one is used for the next step.
CREATE TABLE IF NOT EXISTS film_items (
  id           TEXT PRIMARY KEY,
  film_id      TEXT NOT NULL REFERENCES films (id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('look', 'frame', 'clip', 'voice')),
  -- the character id (look) or shot id (frame, clip, voice) in the plan
  target       TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
  -- kie: made by a model on kie.ai · upload: the user's own picture · local: made on this server (free voice)
  source       TEXT NOT NULL CHECK (source IN ('kie', 'upload', 'local')),
  model        TEXT,
  prompt       TEXT NOT NULL DEFAULT '',
  -- the request sent (without the key), for "why does it look like this?"
  params       JSONB,
  task_id      TEXT,
  file         TEXT,
  mime         TEXT,
  -- voice: its length; clip: its length once downloaded
  seconds      NUMERIC(8, 3),
  credits      NUMERIC(10, 2) NOT NULL DEFAULT 0,
  error        TEXT,
  chosen       BOOLEAN NOT NULL DEFAULT false,
  -- the copy on kie.ai's file host (deleted there after 24 hours), so a picture isn't uploaded again for every use
  remote_url   TEXT,
  remote_at    TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_film_items_film ON film_items (film_id, created_at);
CREATE INDEX IF NOT EXISTS idx_film_items_running ON film_items (status) WHERE status = 'running';
-- at most one chosen version per target and kind
CREATE UNIQUE INDEX IF NOT EXISTS idx_film_items_chosen ON film_items (film_id, kind, target) WHERE chosen;

-- Every kie.ai task: what it cost, for the team's budget. Kept when a film is deleted: the credits were spent.
CREATE TABLE IF NOT EXISTS kie_usage (
  id          BIGSERIAL PRIMARY KEY,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  film_id     TEXT REFERENCES films (id) ON DELETE SET NULL,
  item_id     TEXT,
  -- look · frame · clip · voice · test
  step        TEXT NOT NULL,
  model       TEXT NOT NULL,
  task_id     TEXT,
  -- the estimate when started; replaced by what kie.ai reports when the task ends (0 for a failed task)
  credits     NUMERIC(10, 2) NOT NULL DEFAULT 0,
  final       BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS idx_kie_usage_film ON kie_usage (film_id, created_at);
CREATE INDEX IF NOT EXISTS idx_kie_usage_task ON kie_usage (task_id);
