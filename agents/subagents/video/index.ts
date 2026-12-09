import type { AspectRatio, MediaResult } from "@agents/generate";
import { runTake, type TakeHooks } from "@agents/subagents/shared/take";

/**
 * Video agent (reusable subagent): turns a finished shot prompt into a clip that passed the critic. Like the image
 * agent it doesn't write prompts or know about projects; the calling workflow does.
 */

export interface VideoJob {
  prompt: string;
  negativePrompt?: string;
  /** a video model id (backend/lib/media-models.ts or the admin catalog); default: the app's default video model */
  model?: string;
  aspect?: AspectRatio;
  /** clip length (each model clamps it to what it supports) */
  seconds?: number;
  seed?: number;
  /** critic checks (default: the technical "file" check) */
  checks?: readonly string[];
  /** tries in all (default 3) */
  maxAttempts?: number;
  /** frames mode: the first (and, where the model takes one, last) frame, as public URLs */
  firstFrameUrl?: string;
  lastFrameUrl?: string;
  /** the model's Quality tier where it has one */
  quality?: "fast" | "quality";
  /** reference picture of the character, for the critic's "likeness" check */
  reference?: { data: Buffer; mime: string };
}

export type VideoHooks = TakeHooks;
export type VideoResult = MediaResult;

export function runVideoAgent(job: VideoJob, hooks?: VideoHooks): Promise<VideoResult> {
  return runTake("video", job, hooks);
}
