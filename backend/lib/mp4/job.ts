/** An MP4 recording of a project, as the studio sees it (lib/mp4/export-job.ts). Types only: the client imports it. */
export interface Mp4Job {
  status: "running" | "done" | "failed";
  draft: boolean;
  /** pictures recorded, out of `total` (0 of 0 while it starts) */
  done: number;
  total: number;
  startedAt: string;
  finishedAt?: string;
  seconds?: number;
  bytes?: number;
  warnings: string[];
  error?: string;
}
