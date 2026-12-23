-- 3D Studio: sounds as media, published builds (play links) and walkthrough videos.
--   studio3d_builds:  a copy of a design's scene as it was published; anyone with the token can play it. One per design:
--                     publishing again replaces the scene and keeps the link.
--   studio3d_videos:  a design's walkthrough video (the last one made)
ALTER TABLE studio3d_media DROP CONSTRAINT IF EXISTS studio3d_media_kind_check;
ALTER TABLE studio3d_media ADD CONSTRAINT studio3d_media_kind_check CHECK (kind IN ('image', 'video', 'model', 'audio'));

CREATE TABLE IF NOT EXISTS studio3d_builds (
  token        TEXT PRIMARY KEY,
  design_id    TEXT NOT NULL UNIQUE REFERENCES studio3d_designs(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  scene        JSONB NOT NULL,
  version      INTEGER NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS studio3d_videos (
  design_id   TEXT PRIMARY KEY REFERENCES studio3d_designs(id) ON DELETE CASCADE,
  status      TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
  error       TEXT,
  file        TEXT,
  seconds     INTEGER NOT NULL,
  height      INTEGER NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
