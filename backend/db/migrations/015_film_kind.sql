-- AI images next to AI films: the same conversation and steps (plan → pictures), without the videos. Pictures can
-- also be square or 4:5 (social posts); films stay 16:9 or 9:16.

ALTER TABLE films ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'film' CHECK (kind IN ('film', 'image'));

ALTER TABLE films DROP CONSTRAINT IF EXISTS films_aspect_check;
ALTER TABLE films ADD CONSTRAINT films_aspect_check CHECK (aspect IN ('16:9', '9:16', '1:1', '4:5'));
