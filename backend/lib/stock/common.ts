import "server-only";

/** Stock-video libraries the app can search (in order of preference when more than one has a key). */
export type StockProvider = "pixabay" | "pexels";
export const STOCK_PROVIDERS: readonly StockProvider[] = ["pixabay", "pexels"];
export const PROVIDER_NAME: Record<StockProvider, string> = { pixabay: "Pixabay", pexels: "Pexels" };

/** a stock clip larger than this isn't downloaded (a background loop doesn't need it) */
export const MAX_BYTES = 40 * 1024 * 1024;

export class StockError extends Error {
  /** true when the library couldn't be reached at all (network, firewall), not an answer from it */
  constructor(
    message: string,
    readonly network = false,
  ) {
    super(message);
  }
}

/**
 * A library couldn't be reached: the low-level reason helps (an unknown address, a timeout, a firewall). An office
 * firewall that inspects secure connections re-signs them with its own certificate, which the server doesn't trust:
 * never switch the check off; ask IT to let the site through (or give Node the firewall's CA: NODE_EXTRA_CA_CERTS).
 */
export function unreachable(e: unknown, host: string, name: string): StockError {
  const err = e as Error & { cause?: { code?: string } };
  const why = err.cause?.code ?? (err.name === "TimeoutError" ? "timeout" : err.name);
  console.warn(`[stock] ${host} unreachable:`, why, err.cause ?? err.message);
  if (/CERT|SIGNATURE|SELF_SIGNED/i.test(why))
    return new StockError(
      `Your network's firewall blocked the secure connection to ${name} (${host}: ${why}). Ask IT to allow ${host.replace(/^(api|cdn|videos)\./, "")} without SSL inspection, or try another network.`,
      true,
    );
  return new StockError(`Couldn't reach ${name} (${why}). Check the internet connection and try again.`, true);
}

/** One search result, with the file the app would download. */
export interface StockClip {
  id: number;
  /** the clip's page on the library's site */
  url: string;
  by: string;
  byUrl: string;
  /** seconds */
  duration: number;
  /** preview picture */
  image: string;
  file: { link: string; width: number; height: number };
}

/**
 * The file to download from a clip's sizes: a wide one about 720p tall (sharp enough behind text, a few MB), else
 * the nearest from 540p to 1080p, else the smallest at least 360p. Files over MAX_BYTES (when the size is known) are skipped.
 */
export function pickLandscape(files: { link?: string | null; width?: number | null; height?: number | null; size?: number | null }[]): StockClip["file"] | null {
  const ok = files.filter((f) => f.link && f.width && f.height && f.width >= f.height && !(f.size && f.size > MAX_BYTES)) as { link: string; width: number; height: number }[];
  const mid = ok.filter((f) => f.height >= 540 && f.height <= 1080).sort((a, b) => Math.abs(a.height - 720) - Math.abs(b.height - 720) || a.height - b.height);
  const best = mid[0] ?? ok.filter((f) => f.height >= 360).sort((a, b) => a.height - b.height)[0];
  return best ? { link: best.link, width: best.width, height: best.height } : null;
}

export const normalizeQuery = (q: string) =>
  q
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
