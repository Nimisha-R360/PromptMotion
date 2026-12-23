/**
 * AI films, shared by the server and the browser: the shot list, the models on kie.ai with their prices, and the
 * estimate of what a step will cost before it's started (the team shares one prepaid kie.ai balance).
 *
 * Prices are kie.ai's list prices at 720p / 1K (kie.ai/pricing, December 2026). They are estimates only: what a task
 * really cost is what kie.ai reports when it ends (creditsConsumed), and that is what the budget counts.
 */

/** kie.ai sells credits at this price */
export const USD_PER_CREDIT = 0.005;
export const usd = (credits: number) => credits * USD_PER_CREDIT;

/** a film is 16:9 or 9:16 (what the video models make); a picture can also be square or 4:5 (social posts) */
export type FilmAspect = "16:9" | "9:16" | "1:1" | "4:5";
export const FILM_ASPECTS: FilmAspect[] = ["16:9", "9:16"];
export const IMAGE_ASPECTS: FilmAspect[] = ["1:1", "4:5", "9:16", "16:9"];
export const ALL_ASPECTS = ["16:9", "9:16", "1:1", "4:5"] as const satisfies readonly FilmAspect[];
export const aspectsOf = (kind: FilmKind) => (kind === "image" ? IMAGE_ASPECTS : FILM_ASPECTS);

/** film: a video (plan → pictures → storyboard → videos → film) · image: pictures only (plan → pictures) */
export type FilmKind = "film" | "image";
export const FILM_KINDS = ["film", "image"] as const satisfies readonly FilmKind[];

/** the look of every picture and clip; `prompt` is added to each prompt so all shots match */
export const FILM_STYLES = [
  { id: "cartoon3d", label: "3D cartoon", prompt: "3D animated feature-film style (like Pixar), soft cinematic lighting, expressive characters, rich colours" },
  { id: "realistic", label: "Realistic", prompt: "photorealistic live-action commercial, natural light, shot on a cinema camera, shallow depth of field" },
  { id: "product", label: "Product ad", prompt: "premium product commercial, clean studio lighting, sharp detail, soft reflections, uncluttered background" },
  { id: "anime", label: "Anime", prompt: "hand-drawn anime film style, clean line art, soft painted backgrounds, vivid colours" },
  { id: "flat2d", label: "2D illustration", prompt: "flat 2D vector illustration style, clean shapes, bold friendly colours, gentle motion" },
] as const;
export type FilmStyle = (typeof FILM_STYLES)[number]["id"];
export const FILM_STYLE_IDS = FILM_STYLES.map((s) => s.id) as [FilmStyle, ...FilmStyle[]];
export const styleOf = (id: string) => FILM_STYLES.find((s) => s.id === id) ?? FILM_STYLES[0];

// ───────────── the shot list ─────────────

/** someone or something that appears in several shots and must look the same in each */
export interface FilmCharacter {
  id: string;
  name: string;
  kind: "character" | "person" | "product" | "place";
  /** what it looks like, in words (used in every prompt it appears in) */
  look: string;
  /** how it sounds when it speaks on screen, e.g. "a playful little boy, about 6 years old" ("" = doesn't speak) */
  voice: string;
}

/** a line spoken on screen by a character (the video model makes the voice and moves the lips) */
export interface FilmLine {
  /** a character id */
  speaker: string;
  line: string;
}

export interface FilmShot {
  id: string;
  /** a few words, for the storyboard */
  title: string;
  /** what we see: who does what, where */
  action: string;
  /** the camera: framing and movement, e.g. "slow push-in, wide shot" */
  camera: string;
  /** what the narrator says over this shot ("" = no narration) */
  narration: string;
  /** what the characters say on screen, in order (made by the video model, with lip-sync) */
  dialogue: FilmLine[];
  /** where it happens: the id of a character of kind "place" ("" = not set) */
  place: string;
  /** what must match the shot before: where people and things are, their state (cap on/off…), clothes, light */
  continuity: string;
  /** how long the shot lasts, seconds */
  seconds: number;
  /** ids of the characters in it (not the place) */
  cast: string[];
  /** words the app shows over this shot (an offer, a step, a fact), sharp and spelled exactly; missing or "": none */
  onScreen?: string;
  /** one of the brand kit's app screens, shown instead of a filmed shot (nothing is made for it); missing or "": filmed */
  screen?: string;
  /** an animated graphic the app makes itself instead of a filmed shot (free, sharp words and numbers); missing: filmed */
  graphic?: FilmGraphic;
}

// ───────────── graphic shots (lib/film/graphic.ts makes them, free) ─────────────

/**
 * headline: big words that clear into view ("2X POINTS") · counter: a number counting up ("1,000" → "2,000 points") ·
 * price: the old price struck through and the new one landing ("₹999" → "₹499") · offer: a card with the offer and the
 * brand's logo.
 */
export type FilmGraphicKind = "headline" | "counter" | "price" | "offer";
export const GRAPHIC_KINDS: Record<FilmGraphicKind, string> = { headline: "Headline", counter: "Counter", price: "Price drop", offer: "Offer card" };
export const GRAPHIC_KIND_IDS = Object.keys(GRAPHIC_KINDS) as [FilmGraphicKind, ...FilmGraphicKind[]];

export interface FilmGraphic {
  kind: FilmGraphicKind;
  /** headline: the big words · counter: what is counted ("points") · price: what it's for ("Gift voucher") · offer: the offer */
  words: string;
  /** a smaller line: the kicker, the condition ("till 31 December"); missing: none */
  sub?: string;
  /** counter: the number it starts at · price: the old price; missing: none (a counter starts at 0) */
  from?: string;
  /** counter: the number it lands on · price: the new price */
  to?: string;
}

export interface FilmPlan {
  characters: FilmCharacter[];
  shots: FilmShot[];
  /** the closing line of the end screen, shown with the brand's logo and name (missing: no end screen) */
  endCard?: string;
  /** small print the app shows for the whole video, e.g. "T&C apply" or "Dramatisation" (missing: none) */
  note?: string;
  /** the language of the narration and the spoken lines (missing: English) */
  language?: string;
}

/** a shot that shows one of the brand's app screens: no pictures or videos are made for it */
export const isScreenShot = (s: Pick<FilmShot, "screen">) => !!s.screen;
/** a shot that is one of the app's own animated graphics: made here for free, no AI pictures or videos */
export const isGraphicShot = (s: Pick<FilmShot, "graphic">) => !!s.graphic;
/** a shot filmed by the AI models (not an app screen or a graphic): the only kind that costs credits to make */
export const isFilmedShot = (s: Pick<FilmShot, "screen" | "graphic">) => !s.screen && !s.graphic;
/** what the narration is in */
export const planLanguage = (plan: Pick<FilmPlan, "language"> | null | undefined) => plan?.language?.trim() || "English";

export const MAX_SHOTS = 24;
export const MAX_CHARACTERS = 10;
export const MAX_LINES = 6;
export const SHOT_SECONDS = { min: 3, max: 10, default: 6 };
/** the end screen after the last shot (the plan's endCard line with the brand's logo and name), seconds */
export const END_CARD_SECONDS = 3;

// ───────────── what is made for a film ─────────────

/** look: a character's/product's picture · frame: a shot's first frame · clip: a shot's video · voice: its narration */
export type FilmItemKind = "look" | "frame" | "clip" | "voice";
export type FilmItemStatus = "running" | "done" | "failed";

export interface FilmItem {
  id: string;
  kind: FilmItemKind;
  /** a character id (look) or a shot id */
  target: string;
  status: FilmItemStatus;
  source: "kie" | "upload" | "local";
  model: string | null;
  prompt: string;
  /** what it cost (kie.ai credits; an estimate while it runs) */
  credits: number;
  seconds: number | null;
  error: string | null;
  chosen: boolean;
  mime: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** the checker's verdict on a storyboard picture or video (null: not checked: uploads, voices, older versions) */
  check: FilmCheck | null;
  /** this version was made again automatically from that one, which had a problem */
  basedOn: string | null;
}

// ───────────── the checker ─────────────

/** what the checker looks at, with the label shown to the person */
export const CHECKS = {
  people: "People",
  things: "Objects",
  positions: "Positions",
  no_text: "Text",
  action_once: "Repeated action",
  objects_stable: "Objects change",
  one_shot: "Cuts",
} as const;
export type FilmCheckId = keyof typeof CHECKS;
/** a storyboard picture: who and what is there, where, and no text */
export const FRAME_CHECKS: FilmCheckId[] = ["people", "things", "positions", "no_text"];
/** a video: the same, plus each action once, objects that stay the same, one continuous shot */
export const CLIP_CHECKS: FilmCheckId[] = [...FRAME_CHECKS, "action_once", "objects_stable", "one_shot"];

export interface FilmCheckIssue {
  check: FilmCheckId;
  note: string;
}

export interface FilmCheck {
  status: "running" | "passed" | "failed" | "skipped";
  issues: FilmCheckIssue[];
  /** failed: what a corrected version must show */
  fix: string | null;
  /** skipped: why it couldn't be checked · failed: why it wasn't made again automatically */
  note: string | null;
  /** the person decided the warning is wrong */
  ignored: boolean;
}

/** "Fix it" on a shot's video: the director changes the shot; only the video is made again when its picture is right */
export interface FilmVideoFix {
  kind: "clip";
  target: string;
}

/** a storyboard picture that's right: it passed the check, or the person decided the warning is wrong */
export const pictureIsRight = (i: Pick<FilmItem, "check"> | undefined) => i?.check?.status === "passed" || (i?.check?.status === "failed" && i.check.ignored);

/** a problem the person hasn't dismissed */
export const hasProblem = (i: Pick<FilmItem, "check"> | undefined) => i?.check?.status === "failed" && !i.check.ignored;

export interface FilmSettings {
  /** how long the film should be, seconds (the shot list is written for this) */
  targetSeconds: number;
  imageModel: ImageModelId;
  videoModel: VideoModelId;
  /** local: the app's own voice (free) · elevenlabs: ElevenLabs V4 on kie.ai (paid) */
  voiceEngine: "local" | "elevenlabs";
  /** a local voice id (lib/voice/voices.ts) or an ElevenLabs voice name */
  voice: string;
  /** narration as subtitles on the video */
  captions: boolean;
  /**
   * keep the sound the video model made (music, effects): full volume in shots without narration, quietly under it.
   * Shots with dialogue always keep it (it carries the voices).
   */
  clipSound: boolean;
  /** background music: "auto" (the brand kit's first track), "none", or a brand kit track's id */
  music: string;
}

/** what one step of a film has cost so far */
export interface FilmSpend {
  step: FilmItemKind | "test";
  credits: number;
  tasks: number;
}

/**
 * Where a film is in the guided (chat) flow; each step is approved before the next:
 * plan → pictures of the characters and places → storyboard (each shot's first frame) → videos → the film.
 */
export const FILM_STAGES = ["plan", "looks", "frames", "clips", "final"] as const;
export type FilmStage = (typeof FILM_STAGES)[number];
/** pictures: the plan, then the pictures (each one is a "frame", made from the text and any photos uploaded) */
export const IMAGE_STAGES = ["plan", "frames"] as const satisfies readonly FilmStage[];
export const stagesOf = (kind: FilmKind): readonly FilmStage[] => (kind === "image" ? IMAGE_STAGES : FILM_STAGES);

/** what the AI director may suggest making again after a change (the app asks before spending) */
export interface FilmRedo {
  kind: "look" | "frame" | "clip";
  target: string;
}

export interface FilmChatMessage {
  role: "user" | "assistant";
  text: string;
  at: string;
  /** assistant only: things to make again because of the change it made */
  redo?: FilmRedo[];
}

export interface Film {
  id: string;
  kind: FilmKind;
  title: string;
  brief: string;
  style: FilmStyle;
  aspect: FilmAspect;
  settings: FilmSettings;
  plan: FilmPlan | null;
  items: FilmItem[];
  spent: FilmSpend[];
  stage: FilmStage;
  chat: FilmChatMessage[];
  /** the finished MP4, when it has been put together */
  exported: { at: string; bytes: number } | null;
  /** AI videos: the continuity tool's latest result per phase (lib/film/continuity.ts); missing: none yet */
  continuity?: FilmContinuity[];
  createdAt: string;
  updatedAt: string;
}

/** a problem the continuity tool found in one shot */
export interface FilmContinuityIssue {
  /** the shot's id */
  shot: string;
  note: string;
  /** what a corrected version must show */
  fix: string;
}

/**
 * The continuity tool's look at a whole phase of an AI video (every storyboard picture, or every video) or at the
 * finished film. "running" while the phase is made or checked: the app waits for it before the next phase.
 */
export interface FilmContinuity {
  phase: "frame" | "clip" | "final";
  status: "running" | "passed" | "fixed" | "failed" | "skipped";
  round: number;
  issues: FilmContinuityIssue[];
  note: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface FilmSummary {
  id: string;
  kind: FilmKind;
  title: string;
  style: FilmStyle;
  aspect: FilmAspect;
  /** shots (a film) or pictures (images) in the plan */
  shots: number;
  /** videos (a film) or pictures (images) made and chosen */
  clips: number;
  credits: number;
  /** a picture for lists: the first chosen picture or storyboard frame, else a character's picture (an item id; null: none yet) */
  cover: string | null;
  updatedAt: string;
}

// ───────────── models on kie.ai ─────────────

export const IMAGE_MODELS = {
  "nano-banana-2-1": { label: "Nano Banana 2.1", note: "Best value: good quality, cheapest price", credits: 4 },
  "nano-banana-2-lite": { label: "Nano Banana 2 Lite", note: "Fast drafts", credits: 4 },
  "nano-banana-2": { label: "Nano Banana 2", note: "Older, twice the price", credits: 8 },
} as const;
export type ImageModelId = keyof typeof IMAGE_MODELS;
export const IMAGE_MODEL_IDS = Object.keys(IMAGE_MODELS) as [ImageModelId, ...ImageModelId[]];

interface VideoModel {
  label: string;
  note: string;
  /** the clip lengths it can make, seconds */
  seconds: { min: number; max: number; only?: number[] };
  /** credits for a clip of `s` seconds at 720p (kie.ai model pages, checked 2026-12-07 against a real charge) */
  credits: (s: number) => number;
}
export const VIDEO_MODELS = {
  veo3_lite: { label: "Veo 3.1 Lite", note: "Cheapest: 30 credits a clip (4, 6 or 8 s, same price)", seconds: { min: 4, max: 8, only: [4, 6, 8] }, credits: () => 30 },
  veo3_fast: { label: "Veo 3.1 Fast", note: "Better motion, 60 credits a clip", seconds: { min: 4, max: 8, only: [4, 6, 8] }, credits: () => 60 },
  "gemini-omni-1-2": { label: "Gemini Omni 1.2 Flash", note: "9 credits a second", seconds: { min: 3, max: 15 }, credits: (s) => 9 * s },
  "kling-4-flash": { label: "Kling 4.0 Flash", note: "17 credits a second", seconds: { min: 3, max: 20 }, credits: (s) => 17 * s },
  "kling-4": { label: "Kling 4.0", note: "Top quality, 28.5 credits a second", seconds: { min: 3, max: 30 }, credits: (s) => 28.5 * s },
  veo3: { label: "Veo 3.1 Quality", note: "Top quality, 250 credits a clip", seconds: { min: 4, max: 8, only: [4, 6, 8] }, credits: () => 250 },
} as const satisfies Record<string, VideoModel>;
export type VideoModelId = keyof typeof VIDEO_MODELS;
export const VIDEO_MODEL_IDS = Object.keys(VIDEO_MODELS) as [VideoModelId, ...VideoModelId[]];

/** ElevenLabs V4 on kie.ai: billed per character */
export const ELEVENLABS_CREDITS_PER_1000_CHARS = 11.2;
export const ELEVENLABS_VOICES = ["Sarah", "Laura", "Alice", "Matilda", "Jessica", "Lily", "George", "Brian", "Daniel", "Liam", "Will", "Roger"] as const;

export const DEFAULT_FILM_SETTINGS: FilmSettings = {
  targetSeconds: 30,
  imageModel: "nano-banana-2-1",
  videoModel: "veo3_lite",
  voiceEngine: "local",
  voice: "af_heart",
  captions: true,
  clipSound: false,
  music: "auto",
};

/** the clip length a model makes for a shot of `seconds`: the nearest it can, never shorter if it can help it */
export function clipSeconds(model: VideoModelId, seconds: number): number {
  const { min, max, only } = VIDEO_MODELS[model].seconds as VideoModel["seconds"];
  const s = Math.round(Math.min(max, Math.max(min, seconds)));
  return only ? (only.find((o) => o >= s) ?? only[only.length - 1]) : s;
}

/** estimated credits for one item (an app screen or a graphic shot needs no AI picture or video: free) */
export function estimateCredits(kind: FilmItemKind, settings: Pick<FilmSettings, "imageModel" | "videoModel" | "voiceEngine">, shot?: Pick<FilmShot, "seconds" | "narration" | "screen" | "graphic">): number {
  if ((kind === "frame" || kind === "clip") && shot && !isFilmedShot(shot)) return 0;
  if (kind === "look" || kind === "frame") return IMAGE_MODELS[settings.imageModel].credits;
  if (kind === "clip") return VIDEO_MODELS[settings.videoModel].credits(clipSeconds(settings.videoModel, shot?.seconds ?? SHOT_SECONDS.default));
  if (settings.voiceEngine === "local") return 0;
  return Math.ceil(((shot?.narration.length ?? 0) / 1000) * ELEVENLABS_CREDITS_PER_1000_CHARS * 100) / 100;
}

/** a film's spending as one line: "62 credits ($0.31)" */
export const creditsLabel = (credits: number) => `${Number.isInteger(credits) ? credits : credits.toFixed(1)} credits ($${usd(credits).toFixed(2)})`;
