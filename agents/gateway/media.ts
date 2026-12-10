import "server-only";
import { currentSignal, throwIfCancelled, CancelledError } from "@agents/cancel";
import { generateMedia, GenerationError, type MediaKind, type MediaRequest, type MediaResult } from "@agents/generate";
import type { ProgressFn } from "@agents/generators/common";
import { assertSafe } from "@agents/moderation";
import { usageContext, withUsage } from "@agents/usage";
import { traced } from "@agents/trace";
import type { AgentId } from "@backend/lib/agent-registry";
import { DEFAULT_MEDIA_MODELS } from "@backend/lib/media-models";
import { exec, one } from "@backend/lib/db";
import { cachedResult, cacheKey } from "./cache";

/**
 * Model gateway · media (agent-service.png): the only way a subagent reaches an image / video model.
 *
 *   1. content safety on the COMPILED prompt (what the model really receives), before any credit is spent
 *   2. result cache (seeded requests only)
 *   3. per-user daily quota per media kind
 *   4. per-service concurrency, so one service can't starve another on this instance
 *   5. the provider (Kie.ai: timeouts, polling, download, media_usage ledger)
 *
 * Backoff with jitter between attempts is applied by the take loop (it owns the attempts); see `backoffMs`.
 */

export type MediaService = "video" | "character" | (string & {});

/** The user's daily allowance for this media kind is used up (not retryable today). */
export class QuotaExceededError extends GenerationError {
  constructor(kind: MediaKind, limit: number) {
    super(`You've reached today's limit of ${limit} generated ${kind === "video" ? "video clips" : "images"}. It resets at midnight (UTC), or an admin can raise it.`);
    this.name = "QuotaExceededError";
  }
}

// ───────────── quotas ─────────────

const QUOTA_DEFAULT: Record<MediaKind, number> = { image: 300, video: 40 };
const QUOTA_ENV: Record<MediaKind, string> = { image: "MEDIA_QUOTA_IMAGE_PER_DAY", video: "MEDIA_QUOTA_VIDEO_PER_DAY" };
let quotaCache: { at: number; value: Record<MediaKind, number> } | null = null;

/** Daily generations per user and kind: app_settings `quota.media.<kind>.day`, else the env var, else the default. 0 = unlimited. */
export async function mediaQuotas(): Promise<Record<MediaKind, number>> {
  if (quotaCache && Date.now() - quotaCache.at < 10_000) return quotaCache.value;
  const read = async (kind: MediaKind) => {
    const saved = await one<{ value: string }>(`SELECT value FROM app_settings WHERE key = $1`, [`quota.media.${kind}.day`]).catch(() => null);
    const raw = saved?.value ?? process.env[QUOTA_ENV[kind]];
    const n = raw == null || raw.trim() === "" ? NaN : Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : QUOTA_DEFAULT[kind];
  };
  const value = { image: await read("image"), video: await read("video") };
  quotaCache = { at: Date.now(), value };
  return value;
}

async function checkQuota(kind: MediaKind) {
  const limit = (await mediaQuotas())[kind];
  if (!limit) return;
  const ctx = usageContext();
  const userId = ctx?.userId ?? null;
  const projectId = ctx?.projectId ?? null;
  if (!userId && !projectId) return;
  const owner = userId ?? (projectId ? ((await one<{ user_id: string | null }>(`SELECT user_id FROM projects WHERE id = $1`, [projectId]))?.user_id ?? null) : null);
  const today = `kind = $1 AND status = 'success' AND NOT cached AND created_at >= date_trunc('day', now())`;
  // a signed-in user's generations across every project and service; an anonymous project's own generations
  const row = owner
    ? await one<{ n: number }>(`SELECT count(*)::int AS n FROM media_usage WHERE ${today} AND user_id = $2`, [kind, owner])
    : await one<{ n: number }>(`SELECT count(*)::int AS n FROM media_usage WHERE ${today} AND user_id IS NULL AND project_id = $2`, [kind, projectId]);
  // AI films make their pictures and clips as their own kie.ai tasks (recorded per film, not in media_usage): today's
  // successful ones count towards the same allowance
  const films = owner
    ? await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM film_items i JOIN films f ON f.id = i.film_id
          WHERE f.user_id = $1 AND i.source = 'kie' AND i.status = 'done' AND i.kind = ANY($2) AND i.created_at >= date_trunc('day', now())`,
        [owner, kind === "video" ? ["clip"] : ["look", "frame"]],
      )
    : null;
  if ((row?.n ?? 0) + (films?.n ?? 0) >= limit) throw new QuotaExceededError(kind, limit);
}

// ───────────── concurrency per service ─────────────

const CONCURRENCY_DEFAULT: Record<MediaKind, number> = { image: 3, video: 2 };
interface Slot {
  active: number;
  waiting: (() => void)[];
}
declare global {
  var __pmMediaSlots: Map<string, Slot> | undefined;
}
const slots = (globalThis.__pmMediaSlots ??= new Map<string, Slot>());

/** MEDIA_CONCURRENCY_<SERVICE>_<KIND> (e.g. MEDIA_CONCURRENCY_CHARACTER_IMAGE=2), else the kind's default. */
function concurrencyFor(service: string, kind: MediaKind): number {
  const n = Number(process.env[`MEDIA_CONCURRENCY_${service.toUpperCase()}_${kind.toUpperCase()}`]);
  return Number.isInteger(n) && n > 0 ? n : CONCURRENCY_DEFAULT[kind];
}

async function acquire(service: string, kind: MediaKind, signal?: AbortSignal): Promise<() => void> {
  const key = `${service}:${kind}`;
  const slot = slots.get(key) ?? { active: 0, waiting: [] };
  slots.set(key, slot);
  const max = concurrencyFor(service, kind);
  if (slot.active >= max) {
    await new Promise<void>((resolve, reject) => {
      const go = () => {
        signal?.removeEventListener("abort", stop);
        resolve();
      };
      const stop = () => {
        slot.waiting = slot.waiting.filter((w) => w !== go);
        reject(new CancelledError());
      };
      slot.waiting.push(go);
      signal?.addEventListener("abort", stop, { once: true });
    });
  }
  slot.active++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    slot.active--;
    slot.waiting.shift()?.();
  };
}

// ───────────── entry point ─────────────

/** Delay before retrying after a retryable provider error: exponential, capped at 30 s, with full jitter. */
export const backoffMs = (attempt: number) => Math.round(Math.min(30_000, 2_000 * 2 ** Math.max(0, attempt - 1)) * (0.5 + Math.random() * 0.5));

async function recordCacheHit(kind: MediaKind, model: string) {
  const ctx = usageContext();
  await exec(
    `INSERT INTO media_usage (kind, provider, model, status, credits, elapsed_ms, project_id, user_id, service, cached)
     VALUES ($1, 'cache', $2, 'success', 0, 0, $3, COALESCE($4::text, (SELECT user_id FROM projects WHERE id = $3)), $5, true)`,
    [kind, model, ctx?.projectId ?? null, ctx?.userId ?? null, ctx?.service ?? null],
  ).catch((e) => console.warn("[gateway] couldn't record a cache hit:", (e as Error).message));
}

/**
 * Admission for a generation that a service runs as its own provider task (AI films: a kie.ai task that is polled in
 * the background and resumed after a restart), so it can't go through gatewayGenerate. The same checks, in the same
 * order, before any credit is spent: 1. content safety on the prompt the model receives, 3. the user's daily quota,
 * 4. a concurrency slot for the service (from the usage context, e.g. withUsage({ userId, service: "film" })). The
 * result cache (2) doesn't apply: only seeded requests are cached. Returns the slot's release: call it when the task
 * has finished (done or failed).
 */
export async function admitMedia(kind: MediaKind, prompt: string): Promise<() => void> {
  throwIfCancelled();
  if (!prompt.trim()) throw new GenerationError("There is no description to generate from.");
  await assertSafe(prompt, "request");
  await checkQuota(kind);
  return acquire(usageContext()?.service ?? "video", kind, currentSignal());
}

/** Generate one image or clip through the gateway (see the module comment for the order of checks). */
export async function gatewayGenerate(kind: MediaKind, req: MediaRequest, onProgress?: ProgressFn): Promise<MediaResult> {
  throwIfCancelled();
  if (!req.prompt.trim()) throw new GenerationError("There is no shot description to generate from.");
  // 1. the compiled prompt is what the model sees: checked here, whoever wrote it
  await assertSafe(req.prompt, "request");
  const model = req.model || DEFAULT_MEDIA_MODELS[kind];
  // 2. a seeded request that already produced an accepted take
  const key = cacheKey(kind, model, req);
  if (key) {
    const hit = await cachedResult(kind, key);
    if (hit) {
      await recordCacheHit(kind, model);
      return hit;
    }
  }
  // 3. quota, 4. concurrency
  await checkQuota(kind);
  const release = await acquire(usageContext()?.service ?? "video", kind, currentSignal());
  try {
    throwIfCancelled();
    // 5. the provider (traced for the admin console's Agents view)
    const agent: AgentId = kind === "video" ? "video" : "image";
    const out = await traced({ agent, kind: "media", provider: "kie", model }, () => withUsage({ agent }, () => generateMedia(kind, { ...req, model }, onProgress)), (r) =>
      r.seconds ? `${r.seconds.toFixed(1)} s clip in ${Math.round(r.elapsedMs / 1000)} s` : `in ${Math.round(r.elapsedMs / 1000)} s`,
    );
    return { ...out, seed: out.seed ?? req.seed };
  } finally {
    release();
  }
}
