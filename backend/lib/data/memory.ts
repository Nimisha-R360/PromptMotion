import "server-only";
import { exec, one, query, tx, type Db } from "@/lib/db";
import { toVector } from "@/lib/memory/embeddings";

/**
 * Data access for the Director agent's memory (schema: db/migrations/002_agent_memory.sql, design:
 * agents/memory/README.md). Pure storage: what to remember and what to recall is decided in agents/memory.
 */

const json = (v: unknown) => JSON.stringify(v ?? null);

// ─────────────── short-term: message window + rolling summary ───────────────

export interface AgentWindow {
  messages: unknown[];
  /** 0 = no row yet */
  version: number;
  summary: string;
  summarizedCount: number;
}

export async function getWindow(projectId: string): Promise<AgentWindow> {
  const r = await one<{ messages: unknown[]; version: number; summary: string; summarized_count: number }>(
    `SELECT messages, version, summary, summarized_count FROM agent_memory WHERE project_id = $1`,
    [projectId],
  );
  return r ? { messages: r.messages, version: r.version, summary: r.summary, summarizedCount: r.summarized_count } : { messages: [], version: 0, summary: "", summarizedCount: 0 };
}

export interface MemoryJobInput {
  turnId: string;
  payload: Record<string, unknown>;
}

/**
 * Save the window if nobody saved since `expectedVersion` was read, and enqueue the turn's memory job in the same
 * transaction (transactional outbox). Returns false on a version conflict (nothing is written).
 */
export async function commitWindow(projectId: string, expectedVersion: number, messages: unknown[], job: MemoryJobInput | null): Promise<boolean> {
  return tx(async (db) => {
    const saved = await exec(
      `INSERT INTO agent_memory (project_id, messages, version) VALUES ($1, $2, 1)
       ON CONFLICT (project_id) DO UPDATE SET messages = excluded.messages, version = agent_memory.version + 1, updated_at = now()
       WHERE agent_memory.version = $3`,
      [projectId, json(messages), expectedVersion],
      db,
    );
    // 0 rows: someone saved since we read (also covers two racing first saves: the loser sees version 1, not 0)
    if (!saved) return false;
    if (job) await enqueueJob(projectId, job, db);
    return true;
  });
}

export async function setSummary(projectId: string, summary: string, summarizedCount: number) {
  await exec(
    `INSERT INTO agent_memory (project_id, summary, summarized_count) VALUES ($1, $2, $3)
     ON CONFLICT (project_id) DO UPDATE SET summary = excluded.summary, summarized_count = excluded.summarized_count, updated_at = now()`,
    [projectId, summary, summarizedCount],
  );
}

// ─────────────── long-term: memories ───────────────

export type MemoryScope = "project" | "user";
export type MemoryKind = "preference" | "constraint" | "decision" | "fact" | "avoid";
export type MemorySource = "explicit" | "extracted" | "signal";
export type MemoryActor = "explicit" | "extractor" | "user" | "system";

export interface MemoryRecord {
  id: string;
  scope: MemoryScope;
  kind: MemoryKind;
  key: string;
  content: string;
  confidence: number;
  source: MemorySource;
  hits: number;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
}
interface MemoryRow {
  id: string;
  user_id: string | null;
  project_id: string | null;
  scope: MemoryScope;
  kind: MemoryKind;
  key: string;
  content: string;
  confidence: number;
  source: MemorySource;
  hits: number;
  version: number;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
}
const COLS = `id, user_id, project_id, scope, kind, key, content, confidence, source, hits, version, created_at, updated_at, last_used_at`;
const mapMemory = (r: MemoryRow): MemoryRecord => ({
  id: r.id,
  scope: r.scope,
  kind: r.kind,
  key: r.key,
  content: r.content,
  confidence: r.confidence,
  source: r.source,
  hits: r.hits,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  lastUsedAt: r.last_used_at,
});
const snapshot = (r: MemoryRow) => ({ kind: r.kind, key: r.key, content: r.content, confidence: r.confidence, source: r.source });

/** Who a memory belongs to. `userId` stays null until user accounts exist. */
export interface MemoryOwner {
  projectId: string;
  userId?: string | null;
}

/** Every memory visible to this project (its own + the user's, once users exist), newest first. */
export async function listMemories(owner: MemoryOwner): Promise<MemoryRecord[]> {
  const rows = await query<MemoryRow>(
    `SELECT ${COLS} FROM memories
     WHERE (scope = 'project' AND project_id = $1) OR (scope = 'user' AND $2::text IS NOT NULL AND user_id = $2)
     ORDER BY updated_at DESC`,
    [owner.projectId, owner.userId ?? null],
  );
  return rows.map(mapMemory);
}

export interface RecalledMemory extends MemoryRecord {
  score: number;
}

/**
 * Hybrid recall inside the owner's scope: explicit memories and constraints first, then
 * 0.45·vector similarity + 0.20·keyword match + 0.25·confidence + 0.10·recency (30-day half-life-ish decay).
 * The project / user filter runs first, so small scopes are scored exactly (no ANN approximation).
 */
export async function recallMemories(owner: MemoryOwner, opts: { text: string; vector: number[] | null; limit: number }): Promise<RecalledMemory[]> {
  const words = [...new Set(opts.text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].slice(0, 24);
  const tsq = words.join(" | ");
  const rows = await query<MemoryRow & { score: number }>(
    `SELECT ${COLS},
       0.45 * (CASE WHEN $3::halfvec IS NULL OR embedding IS NULL THEN 0 ELSE 1 - (embedding <=> $3::halfvec) END)
     + 0.20 * (CASE WHEN $4 = '' THEN 0 ELSE LEAST(ts_rank(content_tsv, to_tsquery('simple', $4)) * 10, 1) END)
     + 0.25 * confidence
     + 0.10 * exp(-extract(epoch FROM now() - updated_at) / 2592000.0) AS score
     FROM memories
     WHERE (scope = 'project' AND project_id = $1) OR (scope = 'user' AND $2::text IS NOT NULL AND user_id = $2)
     ORDER BY (source = 'explicit' OR kind = 'constraint') DESC, score DESC
     LIMIT $5`,
    [owner.projectId, owner.userId ?? null, opts.vector ? toVector(opts.vector) : null, tsq, opts.limit],
  );
  return rows.map((r) => ({ ...mapMemory(r), score: Number(r.score) }));
}

/** Recall bookkeeping (hit counts feed ranking and pruning). */
export async function markUsed(ids: string[]) {
  if (ids.length) await exec(`UPDATE memories SET hits = hits + 1, last_used_at = now() WHERE id = ANY($1::uuid[])`, [ids]);
}

export interface MemoryWrite {
  owner: MemoryOwner;
  scope: MemoryScope;
  kind: MemoryKind;
  key: string;
  content: string;
  confidence: number;
  source: MemorySource;
  sourceMessageId?: number | null;
  actor: MemoryActor;
  turnId?: string | null;
}

/**
 * Insert or replace the memory stored under (scope, owner, key) — one live value per key, so a changed mind
 * replaces the old fact instead of contradicting it. An extracted memory never overwrites an explicit one unless it is
 * near-certain. Every change is written to memory_events. Returns the memory id, or null when the write was skipped.
 */
export async function upsertMemory(w: MemoryWrite): Promise<string | null> {
  const projectId = w.scope === "project" ? w.owner.projectId : null;
  const userId = w.owner.userId ?? null;
  return tx(async (db) => {
    const cur = await one<MemoryRow>(
      `SELECT ${COLS} FROM memories WHERE scope = $1 AND COALESCE(user_id, '') = COALESCE($2, '') AND COALESCE(project_id, '') = COALESCE($3, '') AND key = $4 FOR UPDATE`,
      [w.scope, userId, projectId, w.key],
      db,
    );
    if (cur) {
      if (cur.source === "explicit" && w.source !== "explicit" && w.confidence < 0.9) return null;
      if (cur.content === w.content && cur.kind === w.kind) {
        await exec(`UPDATE memories SET confidence = GREATEST(confidence, $2), updated_at = now() WHERE id = $1`, [cur.id, w.confidence], db);
        return cur.id;
      }
      const next = await one<MemoryRow>(
        `UPDATE memories SET kind = $2, content = $3, confidence = $4, source = $5, source_message_id = $6, embedding = NULL, version = version + 1, updated_at = now()
         WHERE id = $1 RETURNING ${COLS}`,
        [cur.id, w.kind, w.content, w.confidence, w.source, w.sourceMessageId ?? null],
        db,
      );
      await logEvent(db, cur.id, w.owner, "update", snapshot(cur), snapshot(next!), w.actor, w.turnId);
      return cur.id;
    }
    const created = await one<MemoryRow>(
      `INSERT INTO memories (user_id, project_id, scope, kind, key, content, confidence, source, source_message_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${COLS}`,
      [userId, projectId, w.scope, w.kind, w.key, w.content, w.confidence, w.source, w.sourceMessageId ?? null],
      db,
    );
    await logEvent(db, created!.id, w.owner, "create", null, snapshot(created!), w.actor, w.turnId);
    return created!.id;
  });
}

/** Delete memories by id (scoped to the owner, so one project can never delete another's). */
export async function deleteMemories(owner: MemoryOwner, ids: string[], actor: MemoryActor, turnId?: string | null): Promise<number> {
  if (!ids.length) return 0;
  return tx(async (db) => {
    const gone = await query<MemoryRow>(
      `DELETE FROM memories WHERE id = ANY($1::uuid[])
         AND ((scope = 'project' AND project_id = $2) OR (scope = 'user' AND $3::text IS NOT NULL AND user_id = $3))
       RETURNING ${COLS}`,
      [ids, owner.projectId, owner.userId ?? null],
      db,
    );
    for (const r of gone) await logEvent(db, r.id, owner, "delete", snapshot(r), null, actor, turnId);
    return gone.length;
  });
}

export async function deleteMemoriesByKey(owner: MemoryOwner, keys: string[], actor: MemoryActor, turnId?: string | null): Promise<number> {
  if (!keys.length) return 0;
  const rows = await query<{ id: string }>(
    `SELECT id FROM memories WHERE key = ANY($1::text[])
       AND ((scope = 'project' AND project_id = $2) OR (scope = 'user' AND $3::text IS NOT NULL AND user_id = $3))`,
    [keys, owner.projectId, owner.userId ?? null],
  );
  return deleteMemories(owner, rows.map((r) => r.id), actor, turnId);
}

async function logEvent(db: Db, memoryId: string, owner: MemoryOwner, op: "create" | "update" | "delete", before: unknown, after: unknown, actor: MemoryActor, turnId?: string | null) {
  await exec(
    `INSERT INTO memory_events (memory_id, project_id, user_id, op, before, after, actor, turn_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [memoryId, owner.projectId, owner.userId ?? null, op, before == null ? null : json(before), after == null ? null : json(after), actor, turnId ?? null],
    db,
  );
}

/** Memories still waiting for a vector (filled in the background by the memory worker). */
export async function memoriesWithoutEmbedding(limit = 32): Promise<{ id: string; content: string; version: number }[]> {
  return query(`SELECT id, content, version FROM memories WHERE embedding IS NULL ORDER BY updated_at LIMIT $1`, [limit]);
}

/** Store a vector unless the memory changed meanwhile (its version moved on). */
export async function setEmbedding(id: string, version: number, vector: number[]) {
  await exec(`UPDATE memories SET embedding = $3::halfvec WHERE id = $1 AND version = $2`, [id, version, toVector(vector)]);
}

// ─────────────── learned signals (approve / reject per component) ───────────────

export async function recordSignals(projectId: string, componentIds: string[], outcome: "approved" | "rejected") {
  const ids = [...new Set(componentIds.filter(Boolean))];
  if (!ids.length) return;
  const col = outcome === "approved" ? "approved" : "rejected";
  await exec(
    `INSERT INTO memory_signals (project_id, component_id, ${col}) SELECT $1, c, 1 FROM unnest($2::text[]) AS c
     ON CONFLICT (project_id, component_id) DO UPDATE SET ${col} = memory_signals.${col} + 1, updated_at = now()`,
    [projectId, ids],
  );
}

export interface ComponentSignal {
  componentId: string;
  approved: number;
  rejected: number;
}
export async function listSignals(projectId: string): Promise<ComponentSignal[]> {
  return query<ComponentSignal>(
    `SELECT component_id AS "componentId", approved, rejected FROM memory_signals WHERE project_id = $1 ORDER BY rejected DESC, approved DESC`,
    [projectId],
  );
}

// ─────────────── outbox: memory jobs ───────────────

async function enqueueJob(projectId: string, job: MemoryJobInput, db: Db) {
  await exec(`INSERT INTO memory_jobs (project_id, turn_id, payload) VALUES ($1, $2, $3) ON CONFLICT (turn_id) DO NOTHING`, [projectId, job.turnId, json(job.payload)], db);
}

export interface MemoryJob {
  id: number;
  projectId: string;
  turnId: string;
  payload: Record<string, unknown>;
  attempts: number;
}

/** A job left "running" this long is assumed lost (its worker died) and is picked up again. */
const STALE_RUNNING = "5 minutes";

/**
 * Claim the next job. Jobs of one project run strictly one at a time and in order: only a project's oldest open job
 * is claimable, and SKIP LOCKED keeps concurrent workers (other instances) off the same row.
 */
export async function claimJob(): Promise<MemoryJob | null> {
  const r = await one<{ id: number; project_id: string; turn_id: string; payload: Record<string, unknown>; attempts: number }>(
    `UPDATE memory_jobs SET status = 'running', attempts = attempts + 1, started_at = now(), updated_at = now()
     WHERE id = (
       SELECT j.id FROM memory_jobs j
       WHERE ((j.status = 'pending' AND j.run_after <= now()) OR (j.status = 'running' AND j.started_at < now() - interval '${STALE_RUNNING}'))
         AND j.id = (SELECT min(o.id) FROM memory_jobs o WHERE o.project_id = j.project_id AND o.status IN ('pending', 'running'))
       ORDER BY j.id
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     RETURNING id, project_id, turn_id, payload, attempts`,
  );
  return r ? { id: r.id, projectId: r.project_id, turnId: r.turn_id, payload: r.payload, attempts: r.attempts } : null;
}

export async function completeJob(id: number) {
  await exec(`UPDATE memory_jobs SET status = 'done', last_error = NULL, updated_at = now() WHERE id = $1`, [id]);
}

/** Retry with exponential backoff (2, 4, 8, 16 s), then give up. */
export async function failJob(id: number, attempts: number, error: string, maxAttempts = 5) {
  if (attempts >= maxAttempts) await exec(`UPDATE memory_jobs SET status = 'failed', last_error = $2, updated_at = now() WHERE id = $1`, [id, error.slice(0, 2000)]);
  else
    await exec(`UPDATE memory_jobs SET status = 'pending', last_error = $2, run_after = now() + make_interval(secs => $3), updated_at = now() WHERE id = $1`, [
      id,
      error.slice(0, 2000),
      2 ** attempts,
    ]);
}

/** Finished jobs are kept a week for debugging, then removed. */
export async function pruneJobs() {
  await exec(`DELETE FROM memory_jobs WHERE status IN ('done', 'failed') AND updated_at < now() - interval '7 days'`);
}
