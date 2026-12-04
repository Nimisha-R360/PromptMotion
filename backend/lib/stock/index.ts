import "server-only";
import { exec, one, query } from "@/lib/db";
import { MediaRejectedError, saveAsset } from "@/lib/assets";
import type { Backdrop } from "@/runtime/types";
import { normalizeQuery, PROVIDER_NAME, STOCK_PROVIDERS, StockError, unreachable, MAX_BYTES, type StockClip, type StockProvider } from "./common";
import { PEXELS_FILE_HOSTS, pexelsCheck, pexelsSearch } from "./pexels";
import { PIXABAY_FILE_HOSTS, pixabayCheck, pixabaySearch } from "./pixabay";

export * from "./common";

/**
 * Free stock videos played behind a slide's text, from Pixabay or Pexels: search → pick a clip → download it into the
 * project (stored like an uploaded file, marked `source = <library>`). The AI's outline words drive the search.
 */

const LIBRARY: Record<StockProvider, { search: (q: string, key: string) => Promise<StockClip[]>; check: (key: string) => Promise<void>; hosts: RegExp; env: string }> = {
  pixabay: { search: pixabaySearch, check: pixabayCheck, hosts: PIXABAY_FILE_HOSTS, env: "PIXABAY_API_KEY" },
  pexels: { search: pexelsSearch, check: pexelsCheck, hosts: PEXELS_FILE_HOSTS, env: "PEXELS_API_KEY" },
};

// ───────────── settings: the keys, which library is used, and whether new slides get a video automatically ─────────────

const keySetting = (p: StockProvider) => `stock.${p}ApiKey`;
const PROVIDER = "stock.provider";
const AUTO = "stock.auto";

export interface StockSettings {
  /** the library searches use: the one chosen, if it has a key; else the first with a key */
  provider: StockProvider | null;
  apiKey: string | null;
  /** where each library's key comes from: saved in the app, an environment variable, or none */
  keys: Record<StockProvider, "app" | "env" | null>;
  /** new slides get a background video when the outline asked for one */
  auto: boolean;
}

export async function getStockSettings(): Promise<StockSettings> {
  const rows = await query<{ key: string; value: string }>(`SELECT key, value FROM app_settings WHERE key LIKE 'stock.%'`);
  const saved = new Map(rows.map((r) => [r.key, r.value]));
  const keyOf = (p: StockProvider) => saved.get(keySetting(p)) || process.env[LIBRARY[p].env]?.trim() || null;
  const keys = Object.fromEntries(STOCK_PROVIDERS.map((p) => [p, saved.get(keySetting(p)) ? "app" : process.env[LIBRARY[p].env]?.trim() ? "env" : null])) as StockSettings["keys"];
  const chosen = saved.get(PROVIDER) as StockProvider | undefined;
  const provider = chosen && STOCK_PROVIDERS.includes(chosen) && keyOf(chosen) ? chosen : (STOCK_PROVIDERS.find((p) => keyOf(p)) ?? null);
  return { provider, apiKey: provider ? keyOf(provider) : null, keys, auto: saved.get(AUTO) !== "0" };
}

/** What the browser may see: never a key itself. */
export const publicStockSettings = (s: StockSettings) => ({
  hasKey: !!s.apiKey,
  provider: s.provider,
  keys: { pixabay: !!s.keys.pixabay, pexels: !!s.keys.pexels },
  keySource: s.provider ? s.keys[s.provider] : null,
  auto: s.auto,
});
export type PublicStockSettings = ReturnType<typeof publicStockSettings>;

/**
 * `provider` + `apiKey`: save that library's key ("" removes it); a saved key also makes it the library in use.
 * `provider` alone: use that library. `auto`: whether new slides get a video automatically.
 */
export async function saveStockSettings(patch: { provider?: StockProvider; apiKey?: string; auto?: boolean }): Promise<StockSettings> {
  const put = (key: string, value: string) =>
    exec(`INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`, [key, value]);
  if (patch.provider && patch.apiKey !== undefined) {
    if (patch.apiKey.trim()) await put(keySetting(patch.provider), patch.apiKey.trim());
    else await exec(`DELETE FROM app_settings WHERE key = $1`, [keySetting(patch.provider)]);
  }
  if (patch.provider && (patch.apiKey === undefined || patch.apiKey.trim())) await put(PROVIDER, patch.provider);
  if (patch.auto !== undefined) await put(AUTO, patch.auto ? "1" : "0");
  return getStockSettings();
}

/** Checks a library's key with one small request (free). */
export async function checkStockKey(provider: StockProvider, apiKey: string): Promise<{ ok: boolean; reachable: boolean; error: string | null }> {
  try {
    await LIBRARY[provider].check(apiKey);
    return { ok: true, reachable: true, error: null };
  } catch (e) {
    if (!(e instanceof StockError)) throw e;
    return { ok: false, reachable: !e.network, error: e.message };
  }
}

// ───────────── search, choose, download ─────────────

/** Wide videos for some words, best match first (kept for a day: Shuffle and repeated searches don't use the quota). */
export async function searchClips(provider: StockProvider, words: string, apiKey: string): Promise<StockClip[]> {
  const q = normalizeQuery(words);
  if (!q) return [];
  const cached = await one<{ results: StockClip[] }>(`SELECT results FROM stock_searches WHERE provider = $1 AND query = $2 AND fetched_at > now() - interval '1 day'`, [provider, q]);
  if (cached) return cached.results;
  const clips = await LIBRARY[provider].search(q, apiKey);
  await exec(
    `INSERT INTO stock_searches (provider, query, results) VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (provider, query) DO UPDATE SET results = excluded.results, fetched_at = now()`,
    [provider, q, JSON.stringify(clips)],
  );
  return clips;
}

/**
 * The clip to use: the library's best match that isn't already in the video (`exclude`) and lasts the slide
 * (`minSeconds`) without being very long (a smaller file); a shorter one loops. `after`: Shuffle — the next one.
 */
export function chooseClip(clips: StockClip[], opts: { exclude?: Iterable<number>; after?: number; minSeconds?: number }): StockClip | null {
  const exclude = new Set(opts.exclude ?? []);
  if (opts.after != null) exclude.add(opts.after);
  const from = opts.after != null ? clips.findIndex((c) => c.id === opts.after) + 1 : 0;
  const order = [...clips.slice(from), ...clips.slice(0, from)].filter((c) => !exclude.has(c.id));
  const min = opts.minSeconds ?? 6;
  return order.find((c) => c.duration >= min && c.duration <= 40) ?? order.find((c) => c.duration <= 60) ?? order[0] ?? null;
}

/** Download a clip into the project. Returns its `asset:` ref. */
export async function downloadClip(projectId: string, provider: StockProvider, clip: StockClip): Promise<string> {
  const name = PROVIDER_NAME[provider];
  const url = new URL(clip.file.link);
  if (url.protocol !== "https:" || !LIBRARY[provider].hosts.test(url.hostname)) throw new StockError(`${name} sent an unexpected video address, so it wasn't downloaded.`);
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  } catch (e) {
    throw unreachable(e, url.hostname, name);
  }
  if (!res.ok) throw new StockError(`The video couldn't be downloaded from ${name} (${res.status}).`);
  if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) throw new StockError("That video file is too large. Shuffle for another one.");
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_BYTES) throw new StockError("That video file is too large. Shuffle for another one.");
  try {
    return await saveAsset(projectId, data, "video/mp4", `${name} ${clip.id} by ${clip.by}`, provider);
  } catch (e) {
    // the file's contents aren't a video (saveAsset checks every file): skip it for the next match
    if (e instanceof MediaRejectedError) throw new StockError(`${name} sent a file that isn't a playable video. Shuffle for another one.`);
    throw e;
  }
}

/**
 * Search, choose and download a background video for a slide; null when nothing (new) matches the words.
 * A clip that can't be downloaded (too large, a failed download) is skipped for the next match, up to 3 tries.
 */
export async function stockBackdrop(
  projectId: string,
  words: string,
  opts: { provider: StockProvider; apiKey: string; exclude?: Iterable<number>; after?: number; minSeconds?: number },
): Promise<Backdrop | null> {
  const clips = await searchClips(opts.provider, words, opts.apiKey);
  const exclude = new Set(opts.exclude ?? []);
  let failure: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const clip = chooseClip(clips, { ...opts, exclude });
    if (!clip) break;
    try {
      const src = await downloadClip(projectId, opts.provider, clip);
      return { src, source: opts.provider, id: clip.id, query: normalizeQuery(words), by: clip.by, byUrl: clip.byUrl, url: clip.url, duration: clip.duration };
    } catch (e) {
      if (!(e instanceof StockError)) throw e;
      failure = e;
      exclude.add(clip.id);
    }
  }
  // every match failed to download: say why, rather than "no video for these words"
  if (failure) throw failure;
  return null;
}
