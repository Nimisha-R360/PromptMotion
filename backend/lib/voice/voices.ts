/**
 * Voiceover: each slide's narration (written by the AI, editable) is spoken, played in sync with the slides with
 * captions. Two voices:
 *  - ElevenLabs V4 on kie.ai (the default): natural, a few kie.ai credits a slide (agents/voiceover.ts)
 *  - the free voice: Kokoro, a small open text-to-speech model that runs on this server (lib/voice/tts.ts). It also
 *    stands in when ElevenLabs can't record (no kie.ai key, no credits, kie.ai down).
 * Shared by the client (studio) and the server: plain TypeScript, no dependencies.
 */

/** English Kokoro voices worth offering (the better-graded ones of the 28 bundled with kokoro-js). */
export const VOICES = [
  { id: "af_heart", name: "Heart", accent: "American", gender: "female" },
  { id: "af_bella", name: "Bella", accent: "American", gender: "female" },
  { id: "af_nicole", name: "Nicole", accent: "American", gender: "female" },
  { id: "bf_emma", name: "Emma", accent: "British", gender: "female" },
  { id: "am_michael", name: "Michael", accent: "American", gender: "male" },
  { id: "am_fenrir", name: "Fenrir", accent: "American", gender: "male" },
  { id: "am_puck", name: "Puck", accent: "American", gender: "male" },
  { id: "bm_george", name: "George", accent: "British", gender: "male" },
  { id: "bm_fable", name: "Fable", accent: "British", gender: "male" },
] as const;
export type VoiceId = (typeof VOICES)[number]["id"];
export const VOICE_IDS = VOICES.map((v) => v.id) as [VoiceId, ...VoiceId[]];

/**
 * ElevenLabs V4 voices on kie.ai (the same ones films offer, film/types.ts ELEVENLABS_VOICES), each with the free voice
 * closest to it (same accent and gender), which reads the narration when ElevenLabs can't.
 */
export const ELEVEN_VOICES = [
  { id: "Sarah", name: "Sarah", accent: "American", gender: "female", local: "af_heart" },
  { id: "Laura", name: "Laura", accent: "American", gender: "female", local: "af_bella" },
  { id: "Alice", name: "Alice", accent: "British", gender: "female", local: "bf_emma" },
  { id: "Matilda", name: "Matilda", accent: "American", gender: "female", local: "af_nicole" },
  { id: "Jessica", name: "Jessica", accent: "American", gender: "female", local: "af_heart" },
  { id: "Lily", name: "Lily", accent: "British", gender: "female", local: "bf_emma" },
  { id: "George", name: "George", accent: "British", gender: "male", local: "bm_george" },
  { id: "Brian", name: "Brian", accent: "American", gender: "male", local: "am_michael" },
  { id: "Daniel", name: "Daniel", accent: "British", gender: "male", local: "bm_fable" },
  { id: "Liam", name: "Liam", accent: "American", gender: "male", local: "am_puck" },
  { id: "Will", name: "Will", accent: "American", gender: "male", local: "am_fenrir" },
  { id: "Roger", name: "Roger", accent: "American", gender: "male", local: "am_michael" },
] as const satisfies readonly { id: string; name: string; accent: string; gender: string; local: VoiceId }[];
export type ElevenVoiceId = (typeof ELEVEN_VOICES)[number]["id"];
export const ELEVEN_VOICE_IDS = ELEVEN_VOICES.map((v) => v.id) as [ElevenVoiceId, ...ElevenVoiceId[]];

/** elevenlabs: ElevenLabs V4 on kie.ai (paid) · local: the free voice made on this server */
export type VoiceEngine = "elevenlabs" | "local";
export const VOICE_ENGINES = ["elevenlabs", "local"] as const satisfies readonly VoiceEngine[];
/** ElevenLabs V4 on kie.ai is billed by the character (film/types.ts ELEVENLABS_CREDITS_PER_1000_CHARS) */
export const ELEVEN_CREDITS_PER_1000_CHARS = 11.2;
/** what ElevenLabs charges to read `text`, in kie.ai credits */
export const elevenCredits = (text: string) => Math.round(text.replace(/\s+/g, " ").trim().length * ELEVEN_CREDITS_PER_1000_CHARS) / 1000;

const isLocal = (id: unknown): id is VoiceId => (VOICE_IDS as readonly unknown[]).includes(id);
const isEleven = (id: unknown): id is ElevenVoiceId => (ELEVEN_VOICE_IDS as readonly unknown[]).includes(id);
/** the free voice that reads for `id` (an ElevenLabs voice's closest one; a free voice is itself) */
export const localVoiceFor = (id: string): VoiceId => (isLocal(id) ? id : (ELEVEN_VOICES.find((v) => v.id === id)?.local ?? "af_heart"));
/** the ElevenLabs voice closest to `id` (a free voice's counterpart; an ElevenLabs voice is itself) */
export const elevenVoiceFor = (id: string): ElevenVoiceId => {
  if (isEleven(id)) return id;
  const free = VOICES.find((v) => v.id === id);
  return (ELEVEN_VOICES.find((v) => v.local === id) ?? ELEVEN_VOICES.find((v) => free && v.accent === free.accent && v.gender === free.gender) ?? ELEVEN_VOICES[0]).id;
};

export const voiceLabel = (id: string) => {
  const v = VOICES.find((x) => x.id === id) ?? ELEVEN_VOICES.find((x) => x.id === id);
  return v ? `${v.name} · ${v.accent} ${v.gender}` : id;
};

export interface VoiceSettings {
  /** speak each slide's narration (and write one when a slide is designed) */
  on: boolean;
  /** who speaks it: ElevenLabs (the free voice stands in when it can't) or the free voice only */
  engine: VoiceEngine;
  /** an ElevenLabs voice (engine "elevenlabs") or a free voice (engine "local") */
  voice: VoiceId | ElevenVoiceId;
  /** 0.8 slower … 1.2 faster */
  speed: number;
  /** show the narration as captions under the slides */
  captions: boolean;
}
export const DEFAULT_VOICE_SETTINGS: VoiceSettings = { on: false, engine: "elevenlabs", voice: "Sarah", speed: 1, captions: true };

/**
 * Read stored settings defensively (old rows, hand-edited data): anything invalid falls back to the default. A project
 * saved before ElevenLabs (a free voice, no engine) keeps the free voice; a voice that doesn't belong to the engine
 * (the engine was just switched) becomes that engine's closest voice.
 */
export function parseVoiceSettings(raw: unknown): VoiceSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_VOICE_SETTINGS;
  const engine: VoiceEngine = r.engine === "elevenlabs" || r.engine === "local" ? r.engine : isLocal(r.voice) ? "local" : d.engine;
  const known = isLocal(r.voice) || isEleven(r.voice) ? (r.voice as string) : null;
  return {
    on: typeof r.on === "boolean" ? r.on : d.on,
    engine,
    voice: engine === "local" ? localVoiceFor(known ?? d.voice) : elevenVoiceFor(known ?? d.voice),
    speed: typeof r.speed === "number" && r.speed >= 0.8 && r.speed <= 1.2 ? r.speed : d.speed,
    captions: typeof r.captions === "boolean" ? r.captions : d.captions,
  };
}

/**
 * True when a recording's captions (one per spoken sentence) add up to its whole script. An early sentence splitter
 * skipped text around decimals ("4.8"), so those recordings miss words: they count as out of date and get recorded again.
 */
export const voiceCoversText = (v: { text: string; captions?: { text: string }[] }) =>
  !v.captions?.length || v.captions.map((c) => c.text).join(" ") === v.text.replace(/\s+/g, " ").trim();

/**
 * Where a slide's recording stands against the voice settings: none, not recorded, ready, made by the free voice
 * standing in for the ElevenLabs voice chosen (`fallback`: ElevenLabs couldn't record it), or out of date (older words,
 * another voice or speed).
 */
export function voiceState(
  spec: { narration?: string; voice?: { text: string; voice: string; speed: number; captions?: { text: string }[]; fallback?: { for: string } } } | null | undefined,
  settings: { voice: string; speed: number },
): "none" | "unrecorded" | "ready" | "fallback" | "stale" {
  const v = spec?.voice;
  if (!v) return spec?.narration ? "unrecorded" : "none";
  if (v.text !== (spec.narration ?? "").trim() || v.speed !== settings.speed || !voiceCoversText(v)) return "stale";
  if (v.voice === settings.voice) return "ready";
  return v.fallback?.for === settings.voice ? "fallback" : "stale";
}

/** The free voice speaks English only (and the narration is written in English): other languages have no voiceover. */
export const voiceoverLanguageOk = (language: string | undefined) => !language || language === "English";
