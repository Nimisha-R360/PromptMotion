import { estimateMediaCredits, IMAGE_MODELS, mediaCapabilities, VIDEO_MODELS } from "../media-models";
import type { Make } from "./scene-types";

/**
 * 3D Studio · what can be made on Kie.ai and about what it costs. Shared by the server (which charges nothing without
 * the user having seen the same estimate) and the client (which shows it), so there is no server-only code here.
 */

/** the app's image and video models that really make pictures / clips on Kie.ai (agents/generators/kie.ts) */
const IMAGE_IDS = ["nano-banana-2.1", "nano-banana-2", "nano-banana-2-lite", "kling-4.0"];
const VIDEO_IDS = ["veo-3.1", "kling-4.0-flash", "kling-4.0", "gemini-omni-1.2-flash"];
const pick = (ids: string[], list: readonly { id: string; name: string }[]) => ids.flatMap((id) => list.find((m) => m.id === id) ?? []);
export const MAKE_IMAGE_MODELS = pick(IMAGE_IDS, IMAGE_MODELS);
export const MAKE_VIDEO_MODELS = pick(VIDEO_IDS, VIDEO_MODELS);

export const SEED3D = "bytedance/seed3d-3-0-image-to-3d";
/** Seed3D's detail levels offered here, with 4K textures (credits: kie.ai/seed3d-3-0, December 2026) */
export const MODEL_DETAILS = [
  { id: "low", name: "Low", credits: 82.08 },
  { id: "medium", name: "Medium", credits: 90.72 },
  { id: "high", name: "High", credits: 125.28 },
] as const;
export type ModelDetail = (typeof MODEL_DETAILS)[number]["id"];

export interface MakeOptions {
  imageModel: string;
  videoModel: string;
  seconds: number;
  detail: ModelDetail;
  /** a texture that repeats without visible edges (off: a poster or a sign, one whole picture) */
  seamless: boolean;
}
export const DEFAULT_MAKE: MakeOptions = { imageModel: "nano-banana-2.1", videoModel: "veo-3.1", seconds: 8, detail: "low", seamless: true };

export const usesImage = (make: Make) => make === "texture" || make === "model";

/** The clip lengths a video model makes. */
export function clipLengths(model: string): number[] {
  const s = mediaCapabilities("video", model).seconds;
  if (!s) return [];
  return s.only ?? [3, 5, 8, 10, 15, 20, 30].filter((v) => v >= s.min && v <= s.max);
}

/** About how many Kie credits this costs; null when a model has no known price. */
export function estimateMake(make: Make, o: MakeOptions): number | null {
  if (!usesImage(make)) return estimateMediaCredits("video", o.videoModel, o.seconds);
  const picture = estimateMediaCredits("image", o.imageModel);
  if (make === "texture" || picture === null) return picture;
  return Math.round((picture + MODEL_DETAILS.find((d) => d.id === o.detail)!.credits) * 100) / 100;
}
