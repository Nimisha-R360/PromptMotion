-- Image and video models are served through Kie.ai: one gateway, one API key for every image / video model.
UPDATE ai_models
   SET provider = 'kie', id = kind || ':kie:' || model_id, updated_at = now()
 WHERE kind IN ('image', 'video') AND provider <> 'kie';

-- vendor keys saved before the switch are no longer used
DELETE FROM app_settings WHERE key LIKE 'media.key.%' AND key <> 'media.key.kie';
