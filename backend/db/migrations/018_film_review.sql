-- AI films, scene review: every picture, storyboard frame and video is approved, or rejected with feedback (the agent
-- then redesigns it from that feedback), before the next step uses it. A video is only made from an approved frame.

ALTER TABLE film_items ADD COLUMN IF NOT EXISTS review TEXT NOT NULL DEFAULT 'pending'
  CHECK (review IN ('pending', 'approved', 'rejected'));
-- why the person rejected this version (reasons + their words)
ALTER TABLE film_items ADD COLUMN IF NOT EXISTS review_note TEXT;
-- a redesign: the feedback this version was made from, and the version it redesigns
ALTER TABLE film_items ADD COLUMN IF NOT EXISTS feedback TEXT;
ALTER TABLE film_items ADD COLUMN IF NOT EXISTS based_on TEXT;

-- films already past a step were approved step by step before this: their chosen versions count as approved
UPDATE film_items i SET review = 'approved'
FROM films f
WHERE i.film_id = f.id AND i.chosen AND i.status = 'done' AND (
  i.source = 'upload'
  OR (i.kind = 'look' AND f.stage IN ('frames', 'clips', 'final'))
  OR (i.kind = 'frame' AND f.stage IN ('clips', 'final'))
  OR (i.kind = 'clip' AND f.stage = 'final')
);
