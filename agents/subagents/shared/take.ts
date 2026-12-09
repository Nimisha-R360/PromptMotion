import { ActionError } from "@agents/actions-error";
import { currentSignal, throwIfCancelled } from "@agents/cancel";
import { GenerationError, type MediaKind, type MediaProgress, type MediaRequest, type MediaResult } from "@agents/generate";
import { pause } from "@agents/generators/common";
import { backoffMs, cacheKey, gatewayGenerate, storeResult } from "@agents/gateway";
import { DEFAULT_MEDIA_MODELS } from "@backend/lib/media-models";
import { DEFAULT_CHECKS, preflight, reviewTake } from "@agents/subagents/critic";

/**
 * The generate → critic → retry loop shared by the image and video agents. Knows nothing about projects or slides: it
 * takes a finished prompt and returns a take that passed the critic, or throws.
 *
 *  - preflight: a required check that can't run (content safety without a vision model) stops BEFORE any credit is spent
 *  - every generation goes through the model gateway (moderation, cache, quota, concurrency, provider)
 *  - a retryable provider error waits with exponential backoff + jitter before the next attempt
 *  - a seeded job varies the seed on a retry (the same seed would give the same rejected take)
 *  - a seeded take that passed the critic is stored in the result cache
 */

export interface TakeJob extends MediaRequest {
  /** critic checks every take must pass (default: the technical "file" check) */
  checks?: readonly string[];
  /** tries in all, the first one included (default 3: one take and up to 2 retries) */
  maxAttempts?: number;
  /** reference picture for the "likeness" check */
  reference?: { data: Buffer; mime: string };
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
    /** what the rejected attempts cost (provider credits; 0 when it doesn't report them) */
    readonly spentCredits = 0,
  ) {
    super(`The ${kind === "video" ? "video clip" : "image"} failed the quality check ${attempts} times: ${reason}. Try again or describe it differently.`);
    this.name = "TakeRejectedError";
  }
}

export async function runTake(kind: MediaKind, job: TakeJob, hooks: TakeHooks = {}): Promise<MediaResult> {
  const { checks = DEFAULT_CHECKS, maxAttempts = 3, reference, ...req } = job;
  await preflight(kind, checks);
  let lastProblem = "";
  // every generated attempt is paid for, the rejected ones too: the accepted take reports the total
  let spent = 0;
  let priced = false;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    throwIfCancelled();
    const info = { attempt, maxAttempts, ...(attempt > 1 ? { retryReason: lastProblem } : {}) };
    hooks.onAttempt?.(info);
    const attemptReq: MediaRequest = req.seed == null ? req : { ...req, seed: req.seed + attempt - 1 };
    try {
      const take = await gatewayGenerate(kind, attemptReq, (p) => hooks.onProgress?.(p, info));
      if (take.credits != null) {
        spent += take.credits;
        priced = true;
      }
      const verdict = await reviewTake({ kind, take, prompt: attemptReq.prompt, reference }, checks);
      if (verdict.ok) {
        // a fallback model's take isn't what was asked for: don't serve it later as that model's result
        const key = take.cached || take.fallbackFrom ? null : cacheKey(kind, attemptReq.model || DEFAULT_MEDIA_MODELS[kind], attemptReq);
        if (key) await storeResult(key, take);
        return { ...take, ...(priced ? { credits: spent } : {}), attempts: attempt, review: { checks: verdict.passed, safe: verdict.safe } };
      }
      lastProblem = verdict.reason ?? "rejected by the critic";
    } catch (e) {
      if (!(e instanceof GenerationError) || !e.retryable || attempt === maxAttempts) throw e;
      lastProblem = e.message;
      // rate limits and outages: give the provider room before the next attempt (Stop still wakes us at once)
      await pause(backoffMs(attempt), currentSignal());
    }
  }
  throw new TakeRejectedError(kind, maxAttempts, lastProblem, spent);
}
