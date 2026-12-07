import "server-only";
import { nanoid } from "nanoid";
import { exec, one, query } from "@/lib/db";
import { CancelledError, withCancel } from "@agents/cancel";

/**
 * Durable, cancellable project jobs (table project_jobs, migration 003) — the lock for long-running work.
 *
 *  - One running job per project across every server instance (a partial unique index), instead of an in-memory Set.
 *  - The work runs to the end on the server even if the browser's stream drops; the client reconnects with
 *    GET /api/projects/:id/job and reloads the project when the job is no longer running.
 *  - Stop: POST /api/projects/:id/job/cancel flags the job; the instance running it sees the flag on its next
 *    heartbeat (or at once when it is this instance) and aborts — every model call inside the job is cancelled
 *    (agents/cancel.ts) and nothing more is saved.
 *  - A crashed server's job stops sending heartbeats and is marked failed when the next job for that project starts.
 */

export type JobKind = "agent" | "outline" | "slide" | "voice";
export type JobStatus = "running" | "done" | "failed" | "cancelled";
export interface JobInfo {
  id: string;
  kind: JobKind;
  status: JobStatus;
  label: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

const HEARTBEAT_MS = 5_000;
/** a running job without a heartbeat for this long belonged to a server that stopped */
const STALE_SECONDS = 45;

/** jobs running in this process, so a Stop on the same instance aborts immediately */
declare global {
  var __pmJobs: Map<string, AbortController> | undefined;
}
const local = (globalThis.__pmJobs ??= new Map<string, AbortController>());

export interface Job {
  id: string;
  signal: AbortSignal;
  /** latest status text (shown to a client that reconnects) */
  setLabel: (label: string) => void;
  /** run the work: heartbeat, cancellation context and final status; rethrows the work's error */
  run: <T>(fn: () => Promise<T>) => Promise<T>;
}

/** Start a job, or null when another job is already running on this project (→ 409). */
/** A job left "running" by a stopped server (no heartbeat for STALE_SECONDS) is marked failed, so it no longer blocks the project. */
const failStaleJobs = (projectId: string) =>
  exec(
    `UPDATE project_jobs SET status = 'failed', error = 'The server stopped while this was running.', finished_at = now()
      WHERE project_id = $1 AND status = 'running' AND heartbeat_at < now() - make_interval(secs => $2)`,
    [projectId, STALE_SECONDS],
  );

export async function startJob(projectId: string, kind: JobKind, label: string): Promise<Job | null> {
  await failStaleJobs(projectId);
  const id = nanoid(12);
  try {
    await exec(`INSERT INTO project_jobs (id, project_id, kind, status, label) VALUES ($1, $2, $3, 'running', $4)`, [id, projectId, kind, label]);
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return null; // unique: one running job per project
    throw e;
  }
  // keep a project's history short
  void exec(`DELETE FROM project_jobs WHERE project_id = $1 AND status <> 'running' AND finished_at < now() - interval '7 days'`, [projectId]).catch(() => {});

  const ac = new AbortController();
  local.set(id, ac);
  let label_ = label;
  let labelDirty = false;

  const beat = async () => {
    const row = await one<{ cancel_requested: boolean }>(
      `UPDATE project_jobs SET heartbeat_at = now()${labelDirty ? ", label = $2" : ""} WHERE id = $1 RETURNING cancel_requested`,
      labelDirty ? [id, label_] : [id],
    ).catch(() => null);
    labelDirty = false;
    if (row?.cancel_requested && !ac.signal.aborted) ac.abort(new CancelledError());
  };

  const finish = async (status: JobStatus, error?: string) => {
    local.delete(id);
    await exec(`UPDATE project_jobs SET status = $2, error = $3, label = $4, finished_at = now(), heartbeat_at = now() WHERE id = $1`, [
      id,
      status,
      error ?? null,
      label_,
    ]).catch((e) => console.error(`[jobs] could not finish ${id}:`, (e as Error).message));
  };

  return {
    id,
    signal: ac.signal,
    setLabel: (text) => {
      label_ = text.slice(0, 300);
      labelDirty = true;
    },
    run: async (fn) => {
      const timer = setInterval(() => void beat(), HEARTBEAT_MS);
      try {
        const out = await withCancel(ac.signal, fn);
        await finish("done");
        return out;
      } catch (e) {
        const cancelled = e instanceof CancelledError || ac.signal.aborted;
        await finish(cancelled ? "cancelled" : "failed", cancelled ? undefined : (e as Error).message?.slice(0, 500));
        throw cancelled && !(e instanceof CancelledError) ? new CancelledError() : e;
      } finally {
        clearInterval(timer);
      }
    },
  };
}

/** Ask the running job on a project to stop. Returns whether one was running. */
export async function cancelJob(projectId: string): Promise<boolean> {
  const row = await one<{ id: string }>(`UPDATE project_jobs SET cancel_requested = true WHERE project_id = $1 AND status = 'running' RETURNING id`, [projectId]);
  if (!row) return false;
  local.get(row.id)?.abort(new CancelledError()); // same instance: stop now, not at the next heartbeat
  return true;
}

/** The project's running job, or its latest one (for a client reconnecting). */
export async function latestJob(projectId: string): Promise<JobInfo | null> {
  // a dead job must not keep the project "busy" (timeline edits refused, the studio waiting on it forever)
  await failStaleJobs(projectId);
  const rows = await query<{ id: string; kind: JobKind; status: JobStatus; label: string | null; error: string | null; started_at: Date | string; finished_at: Date | string | null }>(
    `SELECT id, kind, status, label, error, started_at, finished_at FROM project_jobs WHERE project_id = $1
      ORDER BY (status = 'running') DESC, started_at DESC LIMIT 1`,
    [projectId],
  );
  const r = rows[0];
  return r ? { id: r.id, kind: r.kind, status: r.status, label: r.label, error: r.error, startedAt: new Date(r.started_at).toISOString(), finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null } : null;
}
