-- AI films linked into projects (unifying the studio and AI films, step 3: link, don't copy).
-- A film belongs to at most one project, and each of its shots is a slide there (slides.brief.film = {filmId, shotId}):
-- the film's data stays in films / film_items, the slide shows the shot's chosen picture or clip.
ALTER TABLE films ADD COLUMN IF NOT EXISTS project_id TEXT REFERENCES projects (id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS films_project_id ON films (project_id) WHERE project_id IS NOT NULL;

-- the shots that were given a slide: a slide the user removed from the project isn't added back
CREATE TABLE IF NOT EXISTS film_shot_links (
  film_id     TEXT NOT NULL REFERENCES films (id) ON DELETE CASCADE,
  shot_id     TEXT NOT NULL,
  project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (film_id, shot_id)
);
