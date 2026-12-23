-- Before a shot's video is made: can it work from its storyboard picture, as the shot is now (lib/film/ready-check.ts).
-- On a frame: { key (the shot's text it was judged against), status, issues, fix, note, ignored, steps }.
ALTER TABLE film_items ADD COLUMN IF NOT EXISTS ready JSONB;
