import "server-only";
import { exec, query } from "@/lib/db";

/**
 * The event log behind GET /api/projects/:id/events (AgentDesign/07 · Streaming to the client). Jobs, confirmations
 * and the project write events here; the SSE route sends them in order, and a client that reconnects with
 * Last-Event-ID gets exactly what it missed. Kept for an hour: after that a client reloads the project instead.
 *
 * In-process listeners make delivery immediate on the instance that wrote the event; other instances see it on their
 * next poll (the route polls the table every second).
 */

export const EVENT_TYPES = [
  "job.queued",
  "job.started",
  "step.progress",
  "take.ready",
  "take.rejected",
  "job.done",
  "job.failed",
  "job.cancelled",
  "project.changed",
  "agent.status",
  "confirm.required",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export interface StoredEvent {
  id: number;
  type: EventType;
  jobId: string | null;
  data: Record<string, unknown>;
  createdAt: string;
}

export const EVENT_TTL_MINUTES = 60;

declare global {
  var __pmEventListeners: Map<string, Set<() => void>> | undefined;
}
const listeners = (globalThis.__pmEventListeners ??= new Map<string, Set<() => void>>());

/** Record an event (and wake this instance's streams). Never throws: events must not fail the work they report. */
export async function publish(e: { projectId: string | null; userId?: string | null; jobId?: string | null; type: EventType; data?: Record<string, unknown> }): Promise<void> {
  try {
    await exec(`INSERT INTO job_events (project_id, user_id, job_id, type, data) VALUES ($1, $2, $3, $4, $5::jsonb)`, [
      e.projectId,
      e.userId ?? null,
      e.jobId ?? null,
      e.type,
      JSON.stringify(e.data ?? {}),
    ]);
    if (e.projectId) for (const wake of listeners.get(e.projectId) ?? []) wake();
    if (Math.random() < 0.02) void pruneEvents();
  } catch (err) {
    console.warn("[events] not recorded:", e.type, (err as Error).message);
  }
}

/** The project's events after `afterId`, oldest first. */
export async function eventsSince(projectId: string, afterId: number, limit = 200): Promise<StoredEvent[]> {
  const rows = await query<{ id: number; type: EventType; job_id: string | null; data: Record<string, unknown>; created_at: string }>(
    `SELECT id, type, job_id, data, created_at FROM job_events
      WHERE project_id = $1 AND id > $2 AND created_at > now() - make_interval(mins => $3)
      ORDER BY id LIMIT $4`,
    [projectId, afterId, EVENT_TTL_MINUTES, limit],
  );
  return rows.map((r) => ({ id: r.id, type: r.type, jobId: r.job_id, data: r.data, createdAt: r.created_at }));
}

/** The id of the project's newest event (0 when there is none): where a fresh subscription starts. */
export async function lastEventId(projectId: string): Promise<number> {
  const rows = await query<{ id: number | null }>(`SELECT max(id) AS id FROM job_events WHERE project_id = $1`, [projectId]);
  return rows[0]?.id ?? 0;
}

/** Be woken when this instance writes an event for the project. Returns the unsubscribe function. */
export function onProjectEvent(projectId: string, wake: () => void): () => void {
  let set = listeners.get(projectId);
  if (!set) listeners.set(projectId, (set = new Set()));
  set.add(wake);
  return () => {
    set!.delete(wake);
    if (!set!.size) listeners.delete(projectId);
  };
}

export async function pruneEvents(): Promise<number> {
  return exec(`DELETE FROM job_events WHERE created_at < now() - make_interval(mins => $1)`, [EVENT_TTL_MINUTES]).catch(() => 0);
}
