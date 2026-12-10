-- Google Flow's character details: the character's voice (a Kokoro voice id, lib/voice/voices.ts) and the optional
-- character info (personality, quirks, mannerisms).
ALTER TABLE characters ADD COLUMN IF NOT EXISTS voice TEXT;
ALTER TABLE characters ADD COLUMN IF NOT EXISTS info TEXT NOT NULL DEFAULT '';
