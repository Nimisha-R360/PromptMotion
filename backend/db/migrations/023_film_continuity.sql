-- AI videos, the continuity tool (lib/film/continuity.ts): after a whole phase is made (every storyboard picture, then
-- every video) one check looks at all the shots together against the characters' pictures: the same people, the same
-- objects, and how each shot flows into the next. Flagged shots are made once more with the fix, checked again, and
-- the flow moves on. After the film is put together the critic looks at the finished video ("final").

CREATE TABLE IF NOT EXISTS film_continuity (
  id          TEXT PRIMARY KEY,
  film_id     TEXT NOT NULL REFERENCES films (id) ON DELETE CASCADE,
  phase       TEXT NOT NULL CHECK (phase IN ('frame', 'clip', 'final')),
  -- running: the phase is being made or checked (the app waits before the next phase) · passed · fixed: flagged shots
  -- were made again and passed · failed: problems left (reported) · skipped: it couldn't run (note says why)
  status      TEXT NOT NULL CHECK (status IN ('running', 'passed', 'fixed', 'failed', 'skipped')),
  -- 1: the first look at the phase · 2: after the flagged shots were made again (only reported then)
  round       INT NOT NULL DEFAULT 1,
  -- [{ "shot": "s02", "note": "Maya's jacket is red, it's blue in her picture", "fix": "…" }]
  issues      JSONB,
  note        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_film_continuity_film ON film_continuity (film_id, created_at DESC);
