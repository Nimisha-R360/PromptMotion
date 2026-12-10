import "server-only";
import fs from "node:fs";
import path from "node:path";
import { signProjectView } from "@/lib/signed";
import type { Mp4Job } from "./job";
import { recordVideo } from "./record";

/**
 * The studio's Export → MP4 (unifying the studio and AI films, step 5): the whole project — designed slides and AI film
 * shots, in the timeline's order — recorded to one MP4 with lib/mp4/record.ts (the same recorder as
 * `npm run record:mp4`). The sound track has the voiceovers, the AI shots' narration and the clips' own sound.
 *
 * A recording runs in the background on this server (it takes minutes); the studio follows it by asking. One runs at a
 * time (each uses up to a few Chromes and ffmpegs); the file stays until the next recording of that project.
 */

export type { Mp4Job };

declare global {
  var __pmMp4Jobs: Map<string, Mp4Job & { file: string; stop: AbortController }> | undefined;
}
const jobs = (globalThis.__pmMp4Jobs ??= new Map());

/** where the recorder's Chrome opens the video: this server (RECORD_ORIGIN when it is reached at another address) */
const origin = () => (process.env.RECORD_ORIGIN ?? `http://127.0.0.1:${process.env.PORT ?? 3001}`).replace(/\/$/, "");
const fileFor = (projectId: string, title: string, draft: boolean) =>
  path.join(process.env.DATA_DIR ?? path.join(process.cwd(), "data"), "exports", projectId, `${(title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").toLowerCase() || "video") + (draft ? "-draft" : "")}.mp4`);

const view = (j: Mp4Job & { file: string; stop: AbortController }): Mp4Job => {
  const { file: _file, stop: _stop, ...out } = j;
  void _file;
  void _stop;
  return out;
};

/** the project's recording (running or the last one), null: none since this server started */
export function mp4Job(projectId: string): Mp4Job | null {
  const j = jobs.get(projectId);
  return j ? view(j) : null;
}

/** the finished MP4's file and download name */
export function mp4File(projectId: string): { file: string; name: string } | null {
  const j = jobs.get(projectId);
  return j?.status === "done" && fs.existsSync(j.file) ? { file: j.file, name: path.basename(j.file) } : null;
}

export class Mp4Busy extends Error {}

/** Start recording the project (`draft`: every designed slide, else the approved ones). */
export async function startMp4(projectId: string, title: string, draft: boolean): Promise<Mp4Job> {
  if ([...jobs.values()].some((j) => j.status === "running")) throw new Mp4Busy("Another video is being recorded to MP4 right now. Try again when it has finished.");
  const prev = jobs.get(projectId);
  if (prev?.file) fs.rmSync(prev.file, { force: true });
  const file = fileFor(projectId, title, draft);
  const job = { status: "running" as const, draft, done: 0, total: 0, startedAt: new Date().toISOString(), warnings: [], file, stop: new AbortController() };
  jobs.set(projectId, job);
  // the folder first: the recorder saves the sound files into it while the pictures are still being recorded
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const token = await signProjectView(projectId, 6 * 3600);
  const query = new URLSearchParams({ record: "1", view: token, ...(draft ? {} : { approved: "1" }) });
  void recordVideo({
    url: `${origin()}/api/projects/${encodeURIComponent(projectId)}/preview?${query}`,
    out: file,
    signal: job.stop.signal,
    onProgress: (done, total) => Object.assign(job, { done, total }),
  }).then(
    async (r) => Object.assign(job, { status: "done", finishedAt: new Date().toISOString(), seconds: r.seconds, bytes: (await fs.promises.stat(r.file)).size, warnings: r.warnings }),
    (e: Error) => Object.assign(job, { status: "failed", finishedAt: new Date().toISOString(), error: job.stop.signal.aborted ? "Stopped." : e.message }),
  );
  return view(job);
}

/** Stop the project's recording (nothing is left behind). */
export function stopMp4(projectId: string): boolean {
  const j = jobs.get(projectId);
  if (j?.status !== "running") return false;
  j.stop.abort();
  return true;
}
