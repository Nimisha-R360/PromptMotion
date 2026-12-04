import "server-only";
import { claimJob, completeJob, failJob, getWindow, memoriesWithoutEmbedding, pruneJobs, setEmbedding, setSummary, type MemoryJob } from "@backend/lib/data/memory";
import { embed, embeddingsEnabled } from "@backend/lib/memory/embeddings";
import { extractMemories, updateSummary, type TurnRecord } from "./consolidate";
import { memoryProfile } from "./profile";
import { withUsage } from "@agents/usage";

/**
 * Background memory worker: drains `memory_jobs` (the outbox written with each turn) and backfills embeddings.
 *
 * Runs inside every server process (started from instrumentation.ts) unless MEMORY_WORKER=off — e.g. on API-only
 * instances when a dedicated worker process runs it. Safe with any number of workers: jobs are claimed with
 * SKIP LOCKED, one project's jobs run in order, and every step is idempotent (keyed upserts, summary rewrite).
 */

const IDLE_POLL_MS = 3_000;
const MAINTENANCE_EVERY_MS = 10 * 60_000;

interface WorkerState {
  started: boolean;
  running: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  lastMaintenance: number;
}
declare global {
  var __pmMemoryWorker: WorkerState | undefined;
}
const state: WorkerState = (globalThis.__pmMemoryWorker ??= { started: false, running: false, timer: null, lastMaintenance: 0 });

async function processJob(job: MemoryJob) {
  const turn = job.payload as unknown as TurnRecord;
  const owner = { projectId: job.projectId, userId: null };
  const profile = await memoryProfile();
  // 1. short-term: fold the messages that left the window into the rolling summary
  if (turn.dropped?.length) {
    const w = await getWindow(job.projectId);
    await setSummary(job.projectId, await updateSummary(w.summary, turn.dropped, profile), w.summarizedCount + turn.dropped.length);
  }
  // 2. long-term: distil durable memories from the exchange (cloud models)
  if (profile.llmExtraction && turn.message) {
    const r = await extractMemories(owner, turn);
    if (r.upserted || r.deleted) console.info(`[memory] ${job.projectId} turn ${turn.turnId}: +${r.upserted} −${r.deleted}`);
  }
}

/** Vectors for memories written without one (explicit, extracted or edited memories). */
async function backfillEmbeddings() {
  if (!embeddingsEnabled()) return;
  for (let round = 0; round < 10; round++) {
    const rows = await memoriesWithoutEmbedding(32);
    if (!rows.length) return;
    const vectors = await embed(rows.map((r) => r.content));
    if (!vectors) return; // provider unavailable: retried on the next pass
    await Promise.all(rows.map((r, i) => setEmbedding(r.id, r.version, vectors[i])));
  }
}

async function drain() {
  if (state.running) return;
  state.running = true;
  try {
    for (let job = await claimJob(); job; job = await claimJob()) {
      try {
        // the memory model calls are counted for the job's project
        await withUsage({ projectId: job.projectId }, () => processJob(job));
        await completeJob(job.id);
      } catch (e) {
        console.warn(`[memory] job ${job.id} (attempt ${job.attempts}) failed:`, (e as Error).message);
        await failJob(job.id, job.attempts, (e as Error).message);
      }
    }
    await backfillEmbeddings();
    if (Date.now() - state.lastMaintenance > MAINTENANCE_EVERY_MS) {
      state.lastMaintenance = Date.now();
      await pruneJobs();
    }
  } catch (e) {
    // database unreachable etc.: try again on the next tick
    console.warn("[memory] worker pass failed:", (e as Error).message);
  } finally {
    state.running = false;
  }
}

function schedule(ms: number) {
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(async () => {
    await drain();
    schedule(IDLE_POLL_MS);
  }, ms);
  state.timer.unref?.();
}

export function startMemoryWorker() {
  if (state.started || process.env.MEMORY_WORKER === "off") return;
  state.started = true;
  schedule(1_000);
  console.info("[memory] worker started");
}

/** Process new work now instead of at the next poll (called after a turn commits its job). */
export function kickMemoryWorker() {
  if (state.started) schedule(0);
}
