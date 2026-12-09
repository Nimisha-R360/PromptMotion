import "server-only";
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { nanoid } from "nanoid";
import { exec, one, query, tx } from "@/lib/db";
import { publish } from "@/lib/events";
import { CancelledError, withCancel } from "@agents/cancel";

/**
 * Generic durable jobs (AgentDesign/07 · Jobs; tables jobs + job_steps, migration 016). Any long action — with or
 * without a project — is enqueued, claimed by a worker and run through checkpoints:
 *
 *   const { id } = await enqueueJob({ kind: "storyboard", input, userId, projectId, maxCredits: 200 });
 *   registerJobHandler("storyboard", async (input, ctx) => {
 *     const plan = await ctx.checkpoint("plan", () => writePlan(input));
 *     const take = await ctx.checkpoint("take-1", async (pay) => { const t = await generate(plan); pay(t.credits); return t; },
 *                                       { estimate: 60 });
 *     for (const shot of plan.shots) await ctx.spawn("shot", { shot });   // child jobs: the parent waits for them
 *     return { plan };
 *   });
 *
 *  - Checkpoints: a finished step's output (and what it cost) is stored in job_steps. A re-run — after a crash, a lost
 *    worker or a retry — returns the stored output instead of running the step again, so a paid step never pays twice.
 *    ctx.idempotencyKey(step) is the same on every attempt, for providers that dedupe requests by key.
 *  - Claim: FOR UPDATE SKIP LOCKED, the user with the fewest running jobs first (round robin), then oldest.
 *  - Lease: the worker heartbeats every 10 s. A job silent for 60 s is re-queued (attempt + 1, up to max_attempts) and
 *    a worker that lost its lease aborts its run.
 *  - Limits: max_credits (spend cap, the job and every ancestor), deadline_at, max_steps. Reaching one stops the job;
 *    what was finished is kept.
 *  - Cancel: cancel_requested (the job and its descendants); every model call inside aborts through agents/cancel.ts.
 *  - Job tree: ctx.spawn() makes child jobs; a parent whose handler returned waits ('waiting') until all its children
 *    have finished, then is done.
 *  - Events: job.queued / job.started / step.progress / job.done / job.failed / job.cancelled for project jobs.
 */

export type QueueJobStatus = "queued" | "running" | "waiting" | "done" | "failed" | "cancelled";
const TERMINAL: QueueJobStatus[] = ["done", "failed", "cancelled"];

export interface QueueJob {
  id: string;
  kind: string;
  userId: string | null;
  projectId: string | null;
  parentId: string | null;
  status: QueueJobStatus;
  label: string | null;
  input: Record<string, unknown>;
  result: unknown;
  error: string | null;
  retryable: boolean;
  attempt: number;
  maxAttempts: number;
  cancelRequested: boolean;
  maxCredits: number | null;
  spentCredits: number;
  maxSteps: number;
  deadlineAt: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

interface Row {
  id: string;
  kind: string;
  user_id: string | null;
  project_id: string | null;
  parent_id: string | null;
  status: QueueJobStatus;
  label: string | null;
  input: Record<string, unknown>;
  result: unknown;
  error: string | null;
  retryable: boolean;
  attempt: number;
  max_attempts: number;
  cancel_requested: boolean;
  max_credits: string | number | null;
  spent_credits: string | number;
  max_steps: number;
  deadline_at: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

const toJob = (r: Row): QueueJob => ({
  id: r.id,
  kind: r.kind,
  userId: r.user_id,
  projectId: r.project_id,
  parentId: r.parent_id,
  status: r.status,
  label: r.label,
  input: r.input,
  result: r.result,
  error: r.error,
  retryable: r.retryable,
  attempt: r.attempt,
  maxAttempts: r.max_attempts,
  cancelRequested: r.cancel_requested,
  maxCredits: r.max_credits == null ? null : Number(r.max_credits),
  spentCredits: Number(r.spent_credits),
  maxSteps: r.max_steps,
  deadlineAt: r.deadline_at,
  createdAt: r.created_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
});

// ───────────── errors that stop a job ─────────────

/** The job (or one of its ancestors) would spend more than its cap. Not retried; what was made is kept. */
export class BudgetExceededError extends Error {
  readonly code = "budget_exceeded";
}
/** The job ran past deadline_at or max_steps. Not retried. */
export class JobLimitError extends Error {
  readonly code = "job_limit";
}
/** Thrown by a handler for a failure worth another attempt (provider outage …): the job is re-queued. */
export class RetryableJobError extends Error {}
/** This worker no longer holds the job (it was re-queued after a missed heartbeat): stop without writing. */
export class LeaseLostError extends Error {}

// ───────────── handlers ─────────────

export interface JobContext {
  job: QueueJob;
  signal: AbortSignal;
  /**
   * Run a step once per job. The stored output is returned on every later attempt. `pay(credits)` records what the
   * step cost; `estimate` is checked against the spend caps before the step runs.
   */
  checkpoint<T>(step: string, fn: (pay: (credits: number) => void) => Promise<T>, opts?: { estimate?: number }): Promise<T>;
  /** the same key on every attempt of this step (for providers that dedupe by key) */
  idempotencyKey(step: string, request?: unknown): string;
  /** latest status text (step.progress event) */
  progress(label: string, data?: Record<string, unknown>): void;
  /** a child job; the parent finishes only when its children have */
  spawn(kind: string, input: Record<string, unknown>, opts?: Pick<EnqueueOptions, "label" | "maxCredits" | "maxAttempts">): Promise<string>;
}

export type JobHandler = (input: Record<string, unknown>, ctx: JobContext) => Promise<unknown>;

declare global {
  var __pmJobHandlers: Map<string, JobHandler> | undefined;
  var __pmJobWorker: { running: number; timer: ReturnType<typeof setTimeout> | null; started: boolean; local: Map<string, AbortController> } | undefined;
}
const handlers = (globalThis.__pmJobHandlers ??= new Map<string, JobHandler>());
const worker = (globalThis.__pmJobWorker ??= { running: 0, timer: null, started: false, local: new Map() });

export function registerJobHandler(kind: string, handler: JobHandler) {
  handlers.set(kind, handler);
}

// ───────────── enqueue / read / cancel / retry ─────────────

export interface EnqueueOptions {
  kind: string;
  input?: Record<string, unknown>;
  userId?: string | null;
  projectId?: string | null;
  parentId?: string | null;
  label?: string;
  maxCredits?: number | null;
  maxAttempts?: number;
  maxSteps?: number;
  deadlineAt?: Date | null;
  /** the same key twice returns the first job instead of making a second one */
  idempotencyKey?: string | null;
}

/** Queue a job. Returns the job and whether it was created now (false: an earlier job had the same idempotency key). */
export async function enqueueJob(o: EnqueueOptions): Promise<{ job: QueueJob; created: boolean }> {
  const id = nanoid(14);
  const row = await one<Row>(
    `INSERT INTO jobs (id, kind, user_id, project_id, parent_id, label, input, max_credits, max_attempts, max_steps, deadline_at, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12)
     ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
    [
      id,
      o.kind,
      o.userId ?? null,
      o.projectId ?? null,
      o.parentId ?? null,
      o.label ?? null,
      JSON.stringify(o.input ?? {}),
      o.maxCredits ?? null,
      o.maxAttempts ?? 3,
      o.maxSteps ?? 200,
      o.deadlineAt ?? null,
      o.idempotencyKey ?? null,
    ],
  );
  if (!row) {
    const existing = await one<Row>(`SELECT * FROM jobs WHERE idempotency_key = $1`, [o.idempotencyKey]);
    return { job: toJob(existing!), created: false };
  }
  const job = toJob(row);
  if (job.projectId) await publish({ projectId: job.projectId, userId: job.userId, jobId: job.id, type: "job.queued", data: { kind: job.kind, label: job.label } });
  kickJobWorker();
  return { job, created: true };
}

export async function getQueueJob(id: string): Promise<QueueJob | null> {
  const r = await one<Row>(`SELECT * FROM jobs WHERE id = $1`, [id]);
  return r ? toJob(r) : null;
}

export async function listProjectJobs(projectId: string, activeOnly = false): Promise<QueueJob[]> {
  const rows = await query<Row>(
    `SELECT * FROM jobs WHERE project_id = $1 ${activeOnly ? "AND status IN ('queued', 'running', 'waiting')" : ""} ORDER BY created_at DESC LIMIT 100`,
    [projectId],
  );
  return rows.map(toJob);
}

/** Ask a job and all its descendants to stop: queued ones are cancelled at once, running ones abort on their next check. */
export async function cancelQueueJob(id: string): Promise<boolean> {
  const rows = await query<{ id: string; status: QueueJobStatus; project_id: string | null; user_id: string | null }>(
    `WITH RECURSIVE tree AS (SELECT id FROM jobs WHERE id = $1 UNION ALL SELECT j.id FROM jobs j JOIN tree t ON j.parent_id = t.id)
     UPDATE jobs SET cancel_requested = true,
            status = CASE WHEN status IN ('queued', 'waiting') THEN 'cancelled' ELSE status END,
            finished_at = CASE WHEN status IN ('queued', 'waiting') THEN now() ELSE finished_at END
      WHERE id IN (SELECT id FROM tree) AND status NOT IN ('done', 'failed', 'cancelled')
      RETURNING id, status, project_id, user_id`,
    [id],
  );
  for (const r of rows) {
    worker.local.get(r.id)?.abort(new CancelledError());
    if (r.status === "cancelled" && r.project_id) await publish({ projectId: r.project_id, userId: r.user_id, jobId: r.id, type: "job.cancelled" });
  }
  return rows.length > 0;
}

/** Run a failed or cancelled job again: its finished steps are kept, so only what didn't finish runs (and pays). */
export async function retryQueueJob(id: string): Promise<boolean> {
  const n = await exec(
    `UPDATE jobs SET status = 'queued', error = NULL, cancel_requested = false, finished_at = NULL, attempt = 0, worker = NULL
      WHERE id = $1 AND status IN ('failed', 'cancelled')`,
    [id],
  );
  if (n) kickJobWorker();
  return n > 0;
}

// ───────────── worker ─────────────

export const HEARTBEAT_MS = 10_000;
export const STALE_SECONDS = 60;
const WORKER_ID = `${hostname()}:${process.pid}:${nanoid(6)}`;
const CONCURRENCY = Math.max(1, Number(process.env.JOB_CONCURRENCY ?? 2));
const IDLE_POLL_MS = 2_000;

/** Re-queue running jobs whose worker went silent (or fail them when out of attempts). Returns how many. */
export async function requeueStaleJobs(staleSeconds = STALE_SECONDS): Promise<number> {
  const rows = await query<{ id: string; status: QueueJobStatus; project_id: string | null; user_id: string | null }>(
    `UPDATE jobs SET status = CASE WHEN attempt >= max_attempts THEN 'failed' ELSE 'queued' END,
            error = CASE WHEN attempt >= max_attempts THEN 'The worker stopped too many times while running this.' ELSE error END,
            finished_at = CASE WHEN attempt >= max_attempts THEN now() ELSE NULL END,
            worker = NULL
      WHERE status = 'running' AND heartbeat_at < now() - make_interval(secs => $1)
      RETURNING id, status, project_id, user_id`,
    [staleSeconds],
  );
  for (const r of rows)
    if (r.project_id) await publish({ projectId: r.project_id, userId: r.user_id, jobId: r.id, type: r.status === "failed" ? "job.failed" : "job.queued", data: { requeued: r.status !== "failed" } });
  return rows.length;
}

/** Claim the next job this process can run: the user with the fewest running jobs first, then the oldest. */
async function claim(): Promise<QueueJob | null> {
  const kinds = [...handlers.keys()];
  if (!kinds.length) return null;
  const r = await one<Row>(
    `WITH running AS (SELECT user_id, count(*) AS n FROM jobs WHERE status = 'running' GROUP BY user_id),
          next AS (
            SELECT j.id FROM jobs j LEFT JOIN running r ON r.user_id IS NOT DISTINCT FROM j.user_id
             WHERE j.status = 'queued' AND j.kind = ANY($2::text[])
             ORDER BY COALESCE(r.n, 0), j.created_at
             FOR UPDATE OF j SKIP LOCKED LIMIT 1)
     UPDATE jobs SET status = 'running', attempt = jobs.attempt + 1, worker = $1, started_at = COALESCE(jobs.started_at, now()), heartbeat_at = now()
       FROM next WHERE jobs.id = next.id RETURNING jobs.*`,
    [WORKER_ID, kinds],
  );
  return r ? toJob(r) : null;
}

/** Claim and run one job (null when the queue has nothing for this process). Used by the loop and by tests. */
export async function runNextJob(): Promise<QueueJob | null> {
  const job = await claim();
  if (!job) return null;
  await runClaimed(job);
  return getQueueJob(job.id);
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);

async function runClaimed(job: QueueJob) {
  const ac = new AbortController();
  worker.local.set(job.id, ac);
  const pub = (type: Parameters<typeof publish>[0]["type"], data?: Record<string, unknown>) =>
    job.projectId ? publish({ projectId: job.projectId, userId: job.userId, jobId: job.id, type, data }) : Promise.resolve();
  let lost = false;
  let label: string | null = job.label;
  let labelDirty = false;
  let steps = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM job_steps WHERE job_id = $1`, [job.id]))?.n ?? 0;

  const beat = async () => {
    const row = await one<{ cancel_requested: boolean; past_deadline: boolean }>(
      `UPDATE jobs SET heartbeat_at = now()${labelDirty ? ", label = $3" : ""} WHERE id = $1 AND worker = $2 AND status = 'running'
       RETURNING cancel_requested, (deadline_at IS NOT NULL AND deadline_at < now()) AS past_deadline`,
      labelDirty ? [job.id, WORKER_ID, label] : [job.id, WORKER_ID],
    ).catch(() => undefined);
    labelDirty = false;
    if (row === null) {
      lost = true;
      ac.abort(new LeaseLostError("lease lost"));
    } else if (row?.cancel_requested) ac.abort(new CancelledError());
    else if (row?.past_deadline) ac.abort(new JobLimitError("The job ran past its deadline."));
  };

  const checkLimits = (estimate: number) =>
    tx(async (db) => {
      const anc = await query<{ id: string; max_credits: string | null; spent_credits: string }>(
        `WITH RECURSIVE anc AS (SELECT id, parent_id FROM jobs WHERE id = $1 UNION ALL SELECT j.id, j.parent_id FROM jobs j JOIN anc ON j.id = anc.parent_id)
         SELECT jobs.id, jobs.max_credits, jobs.spent_credits FROM jobs JOIN anc USING (id)`,
        [job.id],
        db,
      );
      const over = anc.find((a) => a.max_credits != null && Number(a.spent_credits) + estimate > Number(a.max_credits));
      if (over) throw new BudgetExceededError(`This would go over the spending cap (${Number(over.max_credits)} credits; ${Number(over.spent_credits)} spent).`);
    });

  const ctx: JobContext = {
    job,
    signal: ac.signal,
    idempotencyKey: (step, request) => sha(`${job.id}|${step}|${JSON.stringify(request ?? null)}`),
    progress: (text, data) => {
      label = text.slice(0, 300);
      labelDirty = true;
      void pub("step.progress", { label, ...(data ?? {}) });
    },
    async checkpoint<T>(step: string, fn: (pay: (credits: number) => void) => Promise<T>, opts?: { estimate?: number }): Promise<T> {
      const hit = await one<{ output: T }>(`SELECT output FROM job_steps WHERE job_id = $1 AND step = $2`, [job.id, step]);
      if (hit) return hit.output;
      if (ac.signal.aborted) throw ac.signal.reason ?? new CancelledError();
      if (++steps > job.maxSteps) throw new JobLimitError(`The job reached its limit of ${job.maxSteps} steps.`);
      if (opts?.estimate) await checkLimits(opts.estimate);
      let credits = 0;
      const output = await fn((c) => (credits += c));
      if (lost) throw new LeaseLostError("lease lost");
      // the step, what it cost and the running total in one transaction; a concurrent (stale) runner's write loses
      const stored = await tx(async (db) => {
        const inserted = await one<{ output: T }>(
          `INSERT INTO job_steps (job_id, step, output, credits, attempt) VALUES ($1, $2, $3::jsonb, $4, $5)
           ON CONFLICT (job_id, step) DO NOTHING RETURNING output`,
          [job.id, step, JSON.stringify(output ?? null), credits, job.attempt],
          db,
        );
        if (!inserted) return (await one<{ output: T }>(`SELECT output FROM job_steps WHERE job_id = $1 AND step = $2`, [job.id, step], db))!.output;
        if (credits)
          await exec(
            `WITH RECURSIVE anc AS (SELECT id, parent_id FROM jobs WHERE id = $1 UNION ALL SELECT j.id, j.parent_id FROM jobs j JOIN anc ON j.id = anc.parent_id)
             UPDATE jobs SET spent_credits = spent_credits + $2 WHERE id IN (SELECT id FROM anc)`,
            [job.id, credits],
            db,
          );
        return inserted.output;
      });
      return stored;
    },
    async spawn(kind, input, opts) {
      const { job: child } = await enqueueJob({
        kind,
        input,
        userId: job.userId,
        projectId: job.projectId,
        parentId: job.id,
        label: opts?.label,
        maxCredits: opts?.maxCredits ?? null,
        maxAttempts: opts?.maxAttempts,
        // spawning again on a re-run returns the same child
        idempotencyKey: sha(`${job.id}|child|${kind}|${JSON.stringify(input)}`),
      });
      return child.id;
    },
  };

  await pub("job.started", { kind: job.kind, attempt: job.attempt });
  const timer = setInterval(() => void beat(), HEARTBEAT_MS);
  try {
    const handler = handlers.get(job.kind);
    if (!handler) throw new Error(`No handler for job kind "${job.kind}"`);
    const result = await withCancel(ac.signal, () => handler(job.input, ctx));
    if (lost) return;
    // children still running: the parent waits for them (finishChildren completes it)
    const open = await one<{ n: number }>(`SELECT count(*)::int AS n FROM jobs WHERE parent_id = $1 AND status NOT IN ('done', 'failed', 'cancelled')`, [job.id]);
    if (open && open.n > 0) {
      await exec(`UPDATE jobs SET status = 'waiting', result = $2::jsonb, label = $3 WHERE id = $1 AND worker = $4`, [job.id, JSON.stringify(result ?? null), label, WORKER_ID]);
    } else {
      await finish(job, "done", { result, label });
      await pub("job.done", { spent: await spentOf(job.id) });
    }
  } catch (e) {
    if (lost || e instanceof LeaseLostError) return; // another worker owns the job now
    const cancelled = e instanceof CancelledError || ac.signal.reason instanceof CancelledError;
    if (cancelled) {
      await finish(job, "cancelled", { label });
      await pub("job.cancelled");
    } else if (e instanceof RetryableJobError && job.attempt < job.maxAttempts) {
      await exec(`UPDATE jobs SET status = 'queued', worker = NULL, error = $2 WHERE id = $1`, [job.id, (e as Error).message.slice(0, 500)]);
      await pub("job.queued", { retry: job.attempt + 1, reason: (e as Error).message });
    } else {
      const limit = e instanceof BudgetExceededError || e instanceof JobLimitError || ac.signal.reason instanceof JobLimitError;
      const message = (ac.signal.reason instanceof JobLimitError ? ac.signal.reason.message : (e as Error).message) || "The job failed.";
      await finish(job, "failed", { error: message, retryable: e instanceof RetryableJobError, label });
      await pub("job.failed", { error: message, code: limit ? (e instanceof BudgetExceededError ? "budget_exceeded" : "job_limit") : "error" });
    }
  } finally {
    clearInterval(timer);
    worker.local.delete(job.id);
    if (!lost && job.parentId) await finishParentIfDone(job.parentId);
  }
}

async function spentOf(id: string) {
  return { credits: Number((await one<{ s: string }>(`SELECT spent_credits AS s FROM jobs WHERE id = $1`, [id]))?.s ?? 0) };
}

async function finish(job: QueueJob, status: QueueJobStatus, o: { result?: unknown; error?: string; retryable?: boolean; label?: string | null }) {
  await exec(
    `UPDATE jobs SET status = $2, result = COALESCE($3::jsonb, result), error = $4, retryable = $5, label = COALESCE($6, label), finished_at = now(), heartbeat_at = now()
      WHERE id = $1 AND worker = $7`,
    [job.id, status, o.result === undefined ? null : JSON.stringify(o.result), o.error ?? null, !!o.retryable, o.label ?? null, WORKER_ID],
  );
}

/** A waiting parent whose children have all finished is done (failed when every child failed). */
async function finishParentIfDone(parentId: string) {
  const p = await one<{ status: QueueJobStatus; project_id: string | null; user_id: string | null; parent_id: string | null; open: number; failed: number; total: number }>(
    `SELECT p.status, p.project_id, p.user_id, p.parent_id,
            count(c.id) FILTER (WHERE c.status NOT IN ('done', 'failed', 'cancelled'))::int AS open,
            count(c.id) FILTER (WHERE c.status = 'failed')::int AS failed,
            count(c.id)::int AS total
       FROM jobs p LEFT JOIN jobs c ON c.parent_id = p.id WHERE p.id = $1 GROUP BY p.id`,
    [parentId],
  );
  if (!p || p.status !== "waiting" || p.open > 0) return;
  const status: QueueJobStatus = p.total > 0 && p.failed === p.total ? "failed" : "done";
  const n = await exec(`UPDATE jobs SET status = $2, finished_at = now(), error = $3 WHERE id = $1 AND status = 'waiting'`, [
    parentId,
    status,
    status === "failed" ? "Every part of this job failed." : null,
  ]);
  if (!n) return;
  if (p.project_id) await publish({ projectId: p.project_id, userId: p.user_id, jobId: parentId, type: status === "done" ? "job.done" : "job.failed", data: { spent: await spentOf(parentId) } });
  if (p.parent_id) await finishParentIfDone(p.parent_id);
}

/** Wake the worker loop now (after an enqueue). */
export function kickJobWorker() {
  if (!worker.started) return;
  if (worker.timer) clearTimeout(worker.timer);
  worker.timer = setTimeout(loop, 0);
}

async function loop() {
  worker.timer = null;
  try {
    await requeueStaleJobs();
    while (worker.running < CONCURRENCY) {
      const job = await claim();
      if (!job) break;
      worker.running++;
      void runClaimed(job)
        .catch((e) => console.error(`[jobs] ${job.id} crashed:`, (e as Error).message))
        .finally(() => {
          worker.running--;
          kickJobWorker();
        });
    }
  } catch (e) {
    console.warn("[jobs] worker loop:", (e as Error).message);
  }
  if (!worker.timer) worker.timer = setTimeout(loop, IDLE_POLL_MS);
}

/** Start this process's worker (instrumentation.ts). Jobs of kinds no handler is registered for are left to others. */
export function startJobWorker() {
  if (worker.started) return;
  worker.started = true;
  worker.timer = setTimeout(loop, 0);
}

export const isTerminal = (s: QueueJobStatus) => TERMINAL.includes(s);
export const _workerId = WORKER_ID;
