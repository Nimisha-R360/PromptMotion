import { ActionError } from "@agents/actions-error";
import { throwIfCancelled } from "@agents/cancel";
import { generateMedia, GenerationError, type MediaKind, type MediaProgress, type MediaRequest, type MediaResult } from "@agents/generate";
import { DEFAULT_CHECKS, review } from "@agents/subagents/critic";

/**
 * The generate → critic → retry loop shared by the image and video agents. Knows nothing about projects or slides: it
 * takes a finished prompt and returns a take that passed the critic, or throws.
 */

export interface TakeJob extends MediaRequest {
  /** critic checks every take must pass (default: the technical "file" check) */
  checks?: readonly string[];
  /** tries in all, the first one included (default 3: one take and up to 2 retries) */
  maxAttempts?: number;
}

export interface TakeHooks {
  /** a new attempt starts; `retryReason` is why the previous one was rejected */
  onAttempt?: (info: { attempt: number; maxAttempts: number; retryReason?: string }) => void;
  /** the generator's progress during an attempt */
  onProgress?: (progress: MediaProgress, info: { attempt: number; maxAttempts: number; retryReason?: string }) => void;
}

/** Every attempt failed the critic (or a retryable generator error): `reason` is the last problem. */
export class TakeRejectedError extends ActionError {
  constructor(
    readonly kind: MediaKind,
    readonly attempts: number,
    readonly reason: string,
  ) {
    super(`The ${kind === "video" ? "video clip" : "image"} failed the quality check ${attempts} times: ${reason}. Try again or describe it differently.`);
    this.name = "TakeRejectedError";
  }
}

export async function runTake(kind: MediaKind, job: TakeJob, hooks: TakeHooks = {}): Promise<MediaResult> {
  const { checks = DEFAULT_CHECKS, maxAttempts = 3, ...req } = job;
  let lastProblem = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    throwIfCancelled();
    const info = { attempt, maxAttempts, ...(attempt > 1 ? { retryReason: lastProblem } : {}) };
    hooks.onAttempt?.(info);
    try {
      const take = await generateMedia(kind, req, (p) => hooks.onProgress?.(p, info));
      const verdict = await review({ kind, take, prompt: req.prompt }, checks);
      if (verdict.ok) return take;
      lastProblem = verdict.reason;
    } catch (e) {
      if (!(e instanceof GenerationError) || !e.retryable || attempt === maxAttempts) throw e;
      lastProblem = e.message;
    }
  }
  throw new TakeRejectedError(kind, maxAttempts, lastProblem);
}
