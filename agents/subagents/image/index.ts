import type { AspectRatio, MediaResult } from "@agents/generate";
import { runTake, type TakeHooks } from "@agents/subagents/shared/take";

/**
 * Image agent (reusable subagent): turns a finished image prompt into a still that passed the critic. It doesn't write
 * prompts and doesn't know about projects, slides or characters — the calling workflow (the video studio's shot
 * writer, a character agent, …) writes the prompt and decides what to do with the image.
 */

export interface ImageJob {
  prompt: string;
  negativePrompt?: string;
  /** an image model id (backend/lib/media-models.ts or the admin catalog); default: the app's default image model */
  model?: string;
  aspect?: AspectRatio;
  seed?: number;
  /** critic checks (default: the technical "file" check) */
  checks?: readonly string[];
  /** tries in all (default 3) */
  maxAttempts?: number;
  /** image edit: the picture(s) to edit, as public URLs */
  imageUrls?: string[];
  /** reference picture of the character, for the critic's "likeness" check */
  reference?: { data: Buffer; mime: string };
}

export type ImageHooks = TakeHooks;
export type ImageResult = MediaResult;

export function runImageAgent(job: ImageJob, hooks?: ImageHooks): Promise<ImageResult> {
  return runTake("image", job, hooks);
}
