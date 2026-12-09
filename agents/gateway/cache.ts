import "server-only";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, exec, one, query } from "@backend/lib/db";
import type { MediaKind, MediaRequest, MediaResult } from "@agents/generators/common";

/**
 * Model gateway · result cache: hash(kind, model, compiled prompt, aspect, length, seed) → the stored file.
 * Only SEEDED requests are cached: an unseeded "try again" must give a new take, so it is never served from here.
 * A take is stored only after it passed the critic (agents/subagents/shared/take.ts), so the cache never returns
 * something the critic rejected. Entries live 30 days.
 */

const DIR = path.join(DATA_DIR, "cache", "media");
const TTL_DAYS = 30;
const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov" };

export function cacheKey(kind: MediaKind, model: string, req: MediaRequest): string | null {
  if (req.seed == null) return null;
  const parts = [kind, model, req.prompt.trim(), req.negativePrompt?.trim() ?? "", req.aspect ?? "", kind === "video" ? String(req.seconds ?? "") : "", String(req.seed)];
  // frames, edit sources and the quality tier change the result too (added only when set: existing keys stay valid)
  const extra = [req.firstFrameUrl ?? "", req.lastFrameUrl ?? "", (req.imageUrls ?? []).join(","), req.quality === "quality" ? "q" : ""];
  if (extra.some(Boolean)) parts.push(...extra);
  return createHash("sha256").update(parts.join("␟")).digest("hex");
}

interface Row {
  file: string;
  mime: string;
  seconds: number | null;
  provider: string;
  model: string;
  seed: string | number | null;
}

export async function cachedResult(kind: MediaKind, key: string): Promise<MediaResult | null> {
  const row = await one<Row>(
    `UPDATE result_cache SET hits = hits + 1, last_hit_at = now() WHERE key = $1 AND kind = $2 AND created_at > now() - make_interval(days => $3)
     RETURNING file, mime, seconds, provider, model, seed`,
    [key, kind, TTL_DAYS],
  ).catch(() => null);
  if (!row) return null;
  try {
    const data = await fs.promises.readFile(row.file);
    return { kind, data, mime: row.mime, provider: row.provider, model: row.model, seconds: row.seconds ?? undefined, elapsedMs: 0, seed: row.seed == null ? undefined : Number(row.seed), cached: true };
  } catch {
    // the file is gone: forget the entry
    await exec(`DELETE FROM result_cache WHERE key = $1`, [key]).catch(() => {});
    return null;
  }
}

/** Store a take that passed the critic. Never throws: caching must not fail a generation. */
export async function storeResult(key: string, take: MediaResult): Promise<void> {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const file = path.join(DIR, `${key}.${EXT[take.mime] ?? "bin"}`);
    await fs.promises.writeFile(file, take.data);
    await exec(
      `INSERT INTO result_cache (key, kind, model, provider, file, mime, seconds, seed) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (key) DO UPDATE SET file = excluded.file, mime = excluded.mime, seconds = excluded.seconds, created_at = now()`,
      [key, take.kind, take.model, take.provider, file, take.mime, take.seconds ?? null, take.seed ?? null],
    );
    if (Math.random() < 0.02) void pruneCache();
  } catch (e) {
    console.warn("[cache] couldn't store a take:", (e as Error).message);
  }
}

/** Remove entries older than the TTL (rows and files). */
export async function pruneCache(): Promise<number> {
  try {
    const rows = await query<{ file: string }>(`DELETE FROM result_cache WHERE created_at < now() - make_interval(days => $1) RETURNING file`, [TTL_DAYS]);
    for (const r of rows) fs.rmSync(r.file, { force: true });
    return rows.length;
  } catch (e) {
    console.warn("[cache] prune failed:", (e as Error).message);
    return 0;
  }
}
