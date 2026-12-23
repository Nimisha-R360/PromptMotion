-- AI films, edit mode: a storyboard picture can be changed instead of drawn again. The new version is an edit of the
-- version it is based on (based_on), told what to change (feedback): everything the change doesn't touch stays as it
-- was. Who asked for it: the person (the Change box or the chat), or the checker (a picture with a problem is made
-- once more automatically). NULL: drawn from the shot's description (older versions made again by the checker).
ALTER TABLE film_items ADD COLUMN IF NOT EXISTS edit_by TEXT CHECK (edit_by IN ('person', 'checker'));
