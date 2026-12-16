-- AI films, the checker: every storyboard picture and video a model makes is looked at by a vision model and compared
-- with its shot (people, objects, positions, no text; in a video also repeated actions, objects that change, cuts).
-- A storyboard picture with a problem is made once more automatically: the new version's based_on / feedback (018).

-- null: not checked (uploads, voices, versions made before the checker) · running · passed · failed · skipped
ALTER TABLE film_items ADD COLUMN IF NOT EXISTS check_status TEXT
  CHECK (check_status IN ('running', 'passed', 'failed', 'skipped'));
-- the problems found: [{ "check": "action_once", "note": "at 3 s the card goes back into the machine" }]
ALTER TABLE film_items ADD COLUMN IF NOT EXISTS check_issues JSONB;
-- what a corrected version must show (one sentence from the checker): added to the prompt when it's made again
ALTER TABLE film_items ADD COLUMN IF NOT EXISTS check_fix TEXT;
-- skipped: why it couldn't be checked · failed: why it wasn't made again automatically
ALTER TABLE film_items ADD COLUMN IF NOT EXISTS check_note TEXT;
-- the person looked and decided the warning is wrong
ALTER TABLE film_items ADD COLUMN IF NOT EXISTS check_ignored BOOLEAN NOT NULL DEFAULT false;
