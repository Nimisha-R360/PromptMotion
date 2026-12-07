/**
 * The image and video models the app shipped with (the chat's Image / Video output). The live list is the admin
 * console's model catalog (table ai_models, seeded with these); these stay as the defaults and the offline fallback.
 * The first model of each list is the default.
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

export const DEFAULT_MEDIA_MODELS: MediaModels = { image: IMAGE_MODELS[0].id, video: VIDEO_MODELS[0].id };

/** the display name of a model id ("Veo 3.1"), or the id itself when it isn't in the lists */
export const mediaModelName = (kind: "image" | "video", id: string) => (kind === "image" ? IMAGE_MODELS : VIDEO_MODELS).find((m) => m.id === id)?.name ?? id;
