-- AI films, the guided flow: a conversation with the AI director, and the step the film is on (each step is
-- approved before the next: plan → looks → frames → clips → final).

ALTER TABLE films ADD COLUMN IF NOT EXISTS chat JSONB NOT NULL DEFAULT '[]';
ALTER TABLE films ADD COLUMN IF NOT EXISTS stage TEXT NOT NULL DEFAULT 'plan'
  CHECK (stage IN ('plan', 'looks', 'frames', 'clips', 'final'));

-- films made before this already have videos: open them at the videos step
UPDATE films f SET stage = 'clips'
WHERE stage = 'plan' AND EXISTS (SELECT 1 FROM film_items i WHERE i.film_id = f.id AND i.kind = 'clip' AND i.status = 'done');
