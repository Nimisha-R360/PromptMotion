-- One kie.ai key and one record of what kie.ai costs, for everything that uses it (slides, characters, AI pictures
-- and AI videos), so the admin console sees all of it.

-- (who owns each AI picture set / video, films.user_id, comes from 016_foundations)

-- media_usage also records the steps of AI pictures and videos: which film and item, which step, voices (audio),
-- and tasks still running (their credits are the estimate until kie.ai reports the real cost)
ALTER TABLE media_usage ADD COLUMN IF NOT EXISTS film_id TEXT REFERENCES films (id) ON DELETE SET NULL;
ALTER TABLE media_usage ADD COLUMN IF NOT EXISTS item_id TEXT;
ALTER TABLE media_usage ADD COLUMN IF NOT EXISTS step TEXT;
ALTER TABLE media_usage DROP CONSTRAINT IF EXISTS media_usage_kind_check;
ALTER TABLE media_usage ADD CONSTRAINT media_usage_kind_check CHECK (kind IN ('image', 'video', 'audio'));
ALTER TABLE media_usage DROP CONSTRAINT IF EXISTS media_usage_status_check;
ALTER TABLE media_usage ADD CONSTRAINT media_usage_status_check CHECK (status IN ('running', 'success', 'failed', 'cancelled'));
CREATE INDEX IF NOT EXISTS idx_media_usage_film ON media_usage (film_id, created_at);
CREATE INDEX IF NOT EXISTS idx_media_usage_task ON media_usage (task_id);

-- what AI pictures and videos spent so far (kie_usage, no longer written) moves to media_usage
INSERT INTO media_usage (created_at, kind, provider, model, task_id, status, credits, film_id, item_id, step, elapsed_ms)
SELECT k.created_at,
       CASE k.step WHEN 'clip' THEN 'video' WHEN 'voice' THEN 'audio' ELSE 'image' END,
       'kie', k.model, k.task_id,
       CASE WHEN NOT k.final THEN 'running' WHEN k.credits > 0 THEN 'success' ELSE 'failed' END,
       k.credits, k.film_id, k.item_id, k.step,
       coalesce((SELECT (extract(epoch FROM i.finished_at - i.created_at) * 1000)::int FROM film_items i WHERE i.id = k.item_id AND i.finished_at IS NOT NULL), 0)
FROM kie_usage k
WHERE NOT EXISTS (SELECT 1 FROM media_usage m WHERE m.task_id = k.task_id AND m.film_id IS NOT DISTINCT FROM k.film_id)
ORDER BY k.id;

-- one key: AI pictures and videos used `kie.apiKey`; everything now uses the admin console's `media.key.kie`.
-- The old copy is removed only when the console holds the same key (nothing is lost).
INSERT INTO app_settings (key, value) SELECT 'media.key.kie', value FROM app_settings WHERE key = 'kie.apiKey' ON CONFLICT (key) DO NOTHING;
DELETE FROM app_settings WHERE key = 'kie.apiKey' AND value = (SELECT value FROM app_settings WHERE key = 'media.key.kie');
