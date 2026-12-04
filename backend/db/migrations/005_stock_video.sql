-- Free stock videos (Pexels) that play behind a slide's text.

-- where an asset came from: NULL = the user's own upload, 'pexels' = a stock clip the app downloaded
-- (stock clips are not "the user's media": the planner doesn't have to place them on a slide)
ALTER TABLE assets ADD COLUMN IF NOT EXISTS source TEXT;

-- search results, kept for a day: Shuffle and repeated searches don't use the API's hourly quota again
CREATE TABLE IF NOT EXISTS stock_searches (
  provider    TEXT NOT NULL,
  query       TEXT NOT NULL,
  results     JSONB NOT NULL,
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, query)
);
