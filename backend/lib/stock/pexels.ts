import "server-only";
import { pickLandscape, StockError, unreachable, type StockClip } from "./common";

/**
 * Pexels videos (pexels.com/api). Pexels paused new API keys (Sept 2026): this works with a key someone already has.
 * Rules: 200 requests an hour, 20,000 a month (searches are kept for a day), and the app shows a link to Pexels and
 * credits the creators (the Footage panel does).
 */

const API = "https://api.pexels.com";
/** video files are served from Pexels (and, for older clips, Vimeo) */
export const PEXELS_FILE_HOSTS = /(^|\.)(pexels\.com|vimeo\.com|vimeocdn\.com)$/i;

interface PexelsVideo {
  id: number;
  url: string;
  image: string;
  duration: number;
  user?: { name?: string; url?: string };
  video_files?: { link: string; width: number | null; height: number | null; file_type: string }[];
}

/** GET a Pexels video endpoint (`/v1/videos/…`; the older `/videos/…` path when that one isn't there). */
async function get(path: string, apiKey: string, timeoutMs = 15_000): Promise<Response> {
  const call = (base: string) => fetch(`${API}${base}${path}`, { headers: { Authorization: apiKey }, signal: AbortSignal.timeout(timeoutMs) });
  let res: Response;
  try {
    res = await call("/v1/videos");
    if (res.status === 404) res = await call("/videos");
  } catch (e) {
    throw unreachable(e, "api.pexels.com", "Pexels");
  }
  if (res.ok) return res;
  if (res.status === 401 || res.status === 403) throw new StockError("Pexels didn't accept the API key. Copy it again from pexels.com/api.");
  if (res.status === 429) throw new StockError("Pexels' free limit for this hour is used up (200 searches). Try again later.");
  throw new StockError(`Pexels answered with an error (${res.status}). Try again in a moment.`);
}

/** Checks a key with one small request (free). Throws StockError. */
export async function pexelsCheck(apiKey: string): Promise<void> {
  await get("/popular?per_page=1", apiKey, 10_000);
}

/** The MP4 to download from a Pexels clip's files (see pickLandscape). */
export const pickFile = (files: PexelsVideo["video_files"]) =>
  pickLandscape((files ?? []).filter((f) => f.file_type === "video/mp4").map((f) => ({ link: f.link, width: f.width, height: f.height })));

const toClip = (v: PexelsVideo): StockClip | null => {
  const file = pickFile(v.video_files);
  if (!file || !(v.duration >= 3)) return null;
  return { id: v.id, url: v.url, by: v.user?.name?.trim() || "a Pexels creator", byUrl: v.user?.url || v.url, duration: v.duration, image: v.image, file };
};

/** Wide videos for some words, best match first. */
export async function pexelsSearch(q: string, apiKey: string): Promise<StockClip[]> {
  const res = await get(`/search?${new URLSearchParams({ query: q, orientation: "landscape", per_page: "20" })}`, apiKey);
  const body = (await res.json().catch(() => ({}))) as { videos?: PexelsVideo[] };
  return (body.videos ?? []).map(toClip).filter((c): c is StockClip => !!c);
}
