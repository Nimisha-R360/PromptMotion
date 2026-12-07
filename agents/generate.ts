import "server-only";
import { GenerationError, type MediaKind, type MediaRequest, type MediaResult, type ProgressFn } from "@agents/generators/common";

export { GenerationError, type MediaKind, type MediaRequest, type MediaResult, type MediaProgress, type AspectRatio } from "@agents/generators/common";

/**
 * Generation services (architecture diagram ⑦): one entry point for the image and video agents. The Director and its
 * helpers (Qwen / cloud LLM) decide and write; these only turn a written shot prompt into media.
 *
 *   video: no generator is set up
 *   image: no generator is set up
 */

const NO_IMAGE = "Image generation isn't available: no image generator is set up.";
const NO_VIDEO = "Video generation isn't available: no video generator is set up.";

/** Which service each media type uses and whether it can run right now (for the UI and the Director's state). */
export async function mediaStatus(): Promise<Record<MediaKind, { provider: string; ready: boolean; hint?: string }>> {
  const video = { provider: "none", ready: false, hint: "no video generator is set up" };
  const image = { provider: "none", ready: false, hint: "no image generator is set up" };
  return { image, video };
}

/** Generate one image or video clip from a written shot prompt with the configured provider. */
export async function generateMedia(kind: MediaKind, req: MediaRequest, onProgress?: ProgressFn): Promise<MediaResult> {
  void onProgress;
  if (!req.prompt.trim()) throw new GenerationError("There is no shot description to generate from.");
  throw new GenerationError(kind === "image" ? NO_IMAGE : NO_VIDEO);
}
