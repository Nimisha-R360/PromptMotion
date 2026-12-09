import { ActionError } from "@agents/actions-error";

/**
 * Shared contract of the generation services (diagram ⑦): every provider turns a written shot prompt into media bytes.
 * No LLM here — the video / character services write the prompt (agents/services: spec → compiler), the critic (agents/subagents/critic)
 * checks the result.
 */

export type MediaKind = "image" | "video";
export type AspectRatio = "16:9" | "9:16" | "1:1" | "4:3" | "3:4" | "21:9";

export interface MediaRequest {
  prompt: string;
  negativePrompt?: string;
  aspect?: AspectRatio;
  /** video only: clip length in seconds (each provider clamps it to what it supports) */
  seconds?: number;
  seed?: number;
  /** the model the user picked for this media kind (backend/lib/media-models.ts ids, e.g. "veo-3.1") */
  model?: string;
  /** video, frames mode: public URL of the first frame (and, where the model supports it, the last) */
  firstFrameUrl?: string;
  lastFrameUrl?: string;
  /** image edit: public URLs of the picture(s) to edit / follow */
  imageUrls?: string[];
  /** "quality" picks the model's top tier where it has one (Veo 3.1 Quality); default "fast" */
  quality?: "fast" | "quality";
}

export interface MediaProgress {
  /** queued · in_progress · sampling · encoding · downloading … (providers report their own stages) */
  stage: string;
  /** 0–100 when the provider reports a percentage */
  percent?: number | null;
  /** steps when the provider reports them */
  completed?: number | null;
  total?: number | null;
  queuePosition?: number;
  elapsedMs: number;
}

export interface MediaResult {
  kind: MediaKind;
  data: Buffer;
  /** mime reported by the provider; saveAsset checks the real type from the bytes */
  mime: string;
  /** which service and model made it (shown to the user, stored with the take) */
  provider: string;
  model: string;
  /** video only */
  seconds?: number;
  elapsedMs: number;
  seed?: number;
  /** served from the gateway's result cache (no generation, no cost) */
  cached?: boolean;
  /** the model that was asked for when another one made this take (it failed on the provider's side) */
  fallbackFrom?: string;
  /** what the provider charged, in its credits, when it reports it (Kie.ai creditsConsumed). After the take loop:
   *  the total of every attempt, rejected ones included */
  credits?: number;
  /** set by the take loop: how many attempts it took */
  attempts?: number;
  /** what the critic verified before the take was accepted (set by the take loop) */
  review?: { checks: string[]; safe: boolean };
}

export type ProgressFn = (p: MediaProgress) => void;

/** A problem with a generator (not configured, not running, rejected, failed): shown to the user as is. */
export class GenerationError extends ActionError {
  constructor(
    message: string,
    /** the same request may succeed later (busy queue, rate limit, network) */
    readonly retryable = false,
  ) {
    super(message);
    this.name = "GenerationError";
  }
}

export const env = (k: string, d: string) => process.env[k]?.trim() || d;
export const num = (k: string, d: number) => {
  const v = process.env[k]?.trim();
  return v && Number.isFinite(Number(v)) ? Number(v) : d;
};

/** Wait `ms`, but wake up at once when the job's Stop signal fires. */
export const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

/** Download a generated file (providers return a URL). Size-capped; network trouble is retryable. */
export async function download(url: string, maxBytes: number, signal?: AbortSignal): Promise<{ data: Buffer; mime: string }> {
  let res: Response;
  try {
    res = await fetch(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000) });
  } catch {
    throw new GenerationError("Couldn't download the generated file.", true);
  }
  if (!res.ok) throw new GenerationError(`Couldn't download the generated file (HTTP ${res.status}).`, res.status >= 500);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > maxBytes) throw new GenerationError(`The generated file is too large (${Math.round(len / 1e6)} MB).`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > maxBytes) throw new GenerationError(`The generated file is too large (${Math.round(data.length / 1e6)} MB).`);
  return { data, mime: res.headers.get("content-type")?.split(";")[0].trim() || "application/octet-stream" };
}
