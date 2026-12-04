import "server-only";
import { pickLandscape, StockError, unreachable, type StockClip } from "./common";

/**
 * Pixabay videos (pixabay.com/api/docs). Free key from a Pixabay account. Rules: about 100 requests a minute, results
 * cached for 24 hours (the app keeps searches for a day), clips downloaded to the server rather than linked, and the
 * app shows where the videos come from (the Footage panel credits Pixabay and each creator).
 */

const API = "https://pixabay.com/api/videos/";
/** video files are served from Pixabay's CDN */
export const PIXABAY_FILE_HOSTS = /(^|\.)pixabay\.com$/i;

interface PixabayFile {
  url?: string;
  width?: number;
  height?: number;
  size?: number;
  thumbnail?: string;
}
interface PixabayVideo {
  id: number;
  pageURL: string;
  duration: number;
  user?: string;
  user_id?: number;
  videos?: Partial<Record<"large" | "medium" | "small" | "tiny", PixabayFile>>;
}

/** The key goes in the address (Pixabay's way): it is never logged. */
async function get(params: Record<string, string>, apiKey: string, timeoutMs = 15_000): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${API}?${new URLSearchParams({ key: apiKey, ...params })}`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw unreachable(e, "pixabay.com", "Pixabay");
  }
  if (res.ok) return res;
  const text = await res.text().catch(() => "");
  if (res.status === 429) throw new StockError("Pixabay's limit for now is used up (about 100 searches a minute). Try again in a minute.");
  if (res.status === 401 || res.status === 403 || /api key/i.test(text)) throw new StockError("Pixabay didn't accept the API key. Copy it again from pixabay.com/api/docs.");
  throw new StockError(`Pixabay answered with an error (${res.status}). Try again in a moment.`);
}

/** Checks a key with one small search (free). Throws StockError. */
export async function pixabayCheck(apiKey: string): Promise<void> {
  await get({ q: "nature", per_page: "3" }, apiKey, 10_000);
}

export function pixabayClip(v: PixabayVideo): StockClip | null {
  const sizes = Object.values(v.videos ?? {}).map((f) => ({ link: f?.url, width: f?.width, height: f?.height, size: f?.size }));
  const file = pickLandscape(sizes);
  if (!file || !(v.duration >= 3)) return null;
  const by = v.user?.trim() || "a Pixabay creator";
  return {
    id: v.id,
    url: v.pageURL,
    by,
    byUrl: v.user && v.user_id ? `https://pixabay.com/users/${encodeURIComponent(v.user)}-${v.user_id}/` : v.pageURL,
    duration: v.duration,
    image: v.videos?.medium?.thumbnail ?? v.videos?.small?.thumbnail ?? "",
    file,
  };
}

/** Real filmed clips ("film", not animations) for some words, best match first. */
export async function pixabaySearch(q: string, apiKey: string): Promise<StockClip[]> {
  const res = await get({ q, video_type: "film", safesearch: "true", per_page: "20" }, apiKey);
  const body = (await res.json().catch(() => ({}))) as { hits?: PixabayVideo[] };
  return (body.hits ?? []).map(pixabayClip).filter((c): c is StockClip => !!c);
}
