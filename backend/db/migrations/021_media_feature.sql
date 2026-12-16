-- Which feature each kie.ai cost is for, so the admin console can split spending: slides (slide pictures and clips),
-- characters (pictures of the characters and products in AI pictures and videos), pictures (AI pictures) and videos
-- (AI videos: shots, clips and voices). Kept on the row, so it stays right after a picture set or video is deleted.
-- Rows the slides generator writes don't name a feature, so they take the default.

ALTER TABLE media_usage ADD COLUMN IF NOT EXISTS feature TEXT NOT NULL DEFAULT 'slides'
  CHECK (feature IN ('slides', 'characters', 'pictures', 'videos'));

-- AI pictures and videos so far (they have a step); a deleted picture set's pictures can't be told apart, so they count as videos
UPDATE media_usage m
   SET feature = CASE
         WHEN m.step = 'look' THEN 'characters'
         WHEN (SELECT f.kind FROM films f WHERE f.id = m.film_id) = 'image' THEN 'pictures'
         ELSE 'videos'
       END
 WHERE m.step IS NOT NULL;
