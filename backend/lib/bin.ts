import "server-only";
import { deleteProjectAssets } from "@/lib/assets";
import { purgeExpiredBin } from "@/lib/data/projects";

/**
 * Remove the videos that have been in the Bin for 30 days: their rows (slides, chat, jobs, memory cascade) and their
 * uploaded files. Runs when a server starts, every few hours after, and whenever the Bin is listed.
 */
export async function purgeBin(): Promise<number> {
  const ids = await purgeExpiredBin();
  for (const id of ids) deleteProjectAssets(id);
  if (ids.length) console.info(`[bin] removed ${ids.length} video(s) kept for 30 days`);
  return ids.length;
}

const EVERY = 6 * 60 * 60 * 1000;
const g = globalThis as { __pmBinTimer?: ReturnType<typeof setInterval> };

/** start the periodic purge once per server process (survives dev hot reloads) */
export function startBinPurger() {
  if (g.__pmBinTimer) return;
  const run = () => purgeBin().catch((e) => console.error("[bin] purge failed:", (e as Error).message));
  void run();
  g.__pmBinTimer = setInterval(run, EVERY);
  g.__pmBinTimer.unref?.();
}
