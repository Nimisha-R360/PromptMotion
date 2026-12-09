/**
 * The image and video models the app shipped with (the chat's Image / Video output), all served by Kie.ai. The live list
 * is the admin console's model catalog (table ai_models, seeded with these); these stay as the offline fallback.
 * The defaults (DEFAULT_MEDIA_MODELS) balance quality and cost.
 */
export interface MediaModel {
  id: string;
  name: string;
}

export const IMAGE_MODELS = [
  { id: "kling-4.0", name: "Kling 4.0" },
  { id: "elevenlabs-v4", name: "ElevenLabs V4" },
  { id: "gemini-omni-1.2-flash", name: "Gemini Omni 1.2 Flash" },
  { id: "veo-3.1", name: "Veo 3.1" },
  { id: "kling-4.0-flash", name: "Kling 4.0 Flash" },
  { id: "veo-3", name: "Veo 3" },
  { id: "nano-banana-2.1", name: "Nano Banana 2.1" },
  { id: "nano-banana-2-lite", name: "Nano Banana 2 Lite" },
  { id: "nano-banana-2", name: "Nano Banana 2" },
] as const satisfies readonly MediaModel[];

export const VIDEO_MODELS = [
  { id: "kling-4.0", name: "Kling 4.0" },
  { id: "elevenlabs-v4", name: "ElevenLabs V4" },
  { id: "gemini-omni-1.2-flash", name: "Gemini Omni 1.2 Flash" },
  { id: "veo-3.1", name: "Veo 3.1" },
  { id: "kling-4.0-flash", name: "Kling 4.0 Flash" },
  { id: "veo-3", name: "Veo 3" },
] as const satisfies readonly MediaModel[];

export type ImageModelId = (typeof IMAGE_MODELS)[number]["id"];
export type VideoModelId = (typeof VIDEO_MODELS)[number]["id"];

export const IMAGE_MODEL_IDS = IMAGE_MODELS.map((m) => m.id) as [ImageModelId, ...ImageModelId[]];
export const VIDEO_MODEL_IDS = VIDEO_MODELS.map((m) => m.id) as [VideoModelId, ...VideoModelId[]];

/** the model a project uses for each media kind (an id from the catalog: the admin console can add more) */
export interface MediaModels {
  image: string;
  video: string;
}

/**
 * The default model per media kind (new videos, the image and video agents without an admin choice):
 *   image  Nano Banana 2.1: the newest Nano Banana, good quality at the lowest price (4 credits a picture)
 *   video  Veo 3.1 (Kie's fast tier, 720p, 4–8 s, with sound): the best quality per credit for short shots
 */
export const DEFAULT_MEDIA_MODELS: MediaModels = { image: "nano-banana-2.1", video: "veo-3.1" };

/**
 * About how many kie.ai credits one take costs (list prices, backend/lib/film/types.ts; what Kie reports at the end is
 * what is recorded). null: no price known for that model (it is always confirmed first).
 */
export function estimateMediaCredits(kind: "image" | "video", modelId: string, seconds?: number, quality: "fast" | "quality" = "fast"): number | null {
  if (kind === "image") return ({ "nano-banana-2.1": 4, "nano-banana-2-lite": 4, "nano-banana-2": 8 } as Record<string, number>)[modelId] ?? null;
  const clamp = (lo: number, hi: number, d: number) => Math.min(hi, Math.max(lo, Math.round(seconds ?? d)));
  switch (modelId) {
    case "veo-3.1":
      return quality === "quality" ? 250 : 60; // veo3 / veo3_fast: one price for 4, 6 or 8 s
    case "kling-4.0":
      return 28.5 * clamp(3, 30, 5);
    case "kling-4.0-flash":
      return 17 * clamp(3, 20, 5);
    case "gemini-omni-1.2-flash":
      return 9 * clamp(3, 15, 6);
    default:
      return null;
  }
}

/** the display name of a model id ("Veo 3.1"), or the id itself when it isn't in the lists */
export const mediaModelName = (kind: "image" | "video", id: string) => (kind === "image" ? IMAGE_MODELS : VIDEO_MODELS).find((m) => m.id === id)?.name ?? id;

/**
 * What a model can do in the shot tools (AgentDesign/03 · Video worker: "capability table per model"): the guard and
 * the UI offer only these. From the kie.ai model pages (agents/generators/kie.ts routes).
 */
export interface MediaCapabilities {
  /** video from a first frame (frames mode) */
  frames: boolean;
  /** a last frame too */
  lastFrame: boolean;
  /** image: edit a given picture */
  edit: boolean;
  /** has a separate Quality tier */
  qualityTier: boolean;
  /** clip lengths it takes (video) */
  seconds?: { min: number; max: number; only?: number[] };
}

export function mediaCapabilities(kind: "image" | "video", modelId: string): MediaCapabilities {
  if (kind === "image") return { frames: false, lastFrame: false, edit: modelId.startsWith("nano-banana"), qualityTier: false };
  switch (modelId) {
    case "veo-3.1":
      return { frames: true, lastFrame: true, edit: false, qualityTier: true, seconds: { min: 4, max: 8, only: [4, 6, 8] } };
    case "kling-4.0":
      return { frames: true, lastFrame: false, edit: false, qualityTier: false, seconds: { min: 3, max: 30 } };
    case "kling-4.0-flash":
      return { frames: true, lastFrame: false, edit: false, qualityTier: false, seconds: { min: 3, max: 20 } };
    case "gemini-omni-1.2-flash":
      return { frames: true, lastFrame: false, edit: false, qualityTier: false, seconds: { min: 3, max: 15 } };
    default:
      return { frames: false, lastFrame: false, edit: false, qualityTier: false };
  }
}
