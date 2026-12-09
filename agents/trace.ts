import "server-only";
import { nanoid } from "nanoid";
import { exec } from "@backend/lib/db";
import type { AgentId } from "@backend/lib/agent-registry";
import { CancelledError } from "@agents/cancel";
import { usageContext } from "@agents/usage";

/**
 * Agent trace (admin console · Agents): every model call and pipeline step an agent makes is timed and saved in
 * `agent_events` (kept 14 days), and the calls in flight on this server are listed live. Never throws: tracing must
 * not break the work it traces.
 */

export type TraceKind = "llm" | "vision" | "media" | "step";

export interface RunningCall {
  id: string;
  agent: AgentId;
  kind: TraceKind;
  provider: string | null;
  model: string | null;
  projectId: string | null;
  startedAt: string;
  detail: string | null;
}

const g = globalThis as { __pmRunning?: Map<string, RunningCall>; __pmTracePruned?: number };
const running = (g.__pmRunning ??= new Map());

/** The calls in flight on this server instance, oldest first. */
export const runningCalls = (): RunningCall[] => [...running.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt));

const isCancel = (e: unknown) => e instanceof CancelledError || (e as Error)?.name === "AbortError";

/** Time `fn` as one call of `agent`, list it while it runs, and save how it went. */
export async function traced<T>(
  e: { agent: AgentId; kind: TraceKind; provider?: string | null; model?: string | null; detail?: string | null },
  fn: () => Promise<T>,
  describe?: (value: T) => string | null | undefined,
): Promise<T> {
  const ctx = usageContext();
  const id = nanoid(10);
  const started = Date.now();
  running.set(id, {
    id,
    agent: e.agent,
    kind: e.kind,
    provider: e.provider ?? null,
    model: e.model ?? null,
    projectId: ctx?.projectId ?? null,
    startedAt: new Date(started).toISOString(),
    detail: e.detail ?? null,
  });
  let status: "ok" | "error" | "cancelled" = "ok";
  let detail = e.detail ?? null;
  try {
    const value = await fn();
    detail = describe?.(value) ?? detail;
    return value;
  } catch (err) {
    status = isCancel(err) ? "cancelled" : "error";
    if (status === "error") detail = ((err as Error)?.message ?? String(err)).slice(0, 300);
    throw err;
  } finally {
    running.delete(id);
    void save({ ...e, status, detail, ms: Date.now() - started, projectId: ctx?.projectId ?? null, userId: ctx?.userId ?? null });
  }
}

async function save(r: { agent: string; kind: TraceKind; status: string; provider?: string | null; model?: string | null; ms: number; detail: string | null; projectId: string | null; userId: string | null }) {
  try {
    await exec(
      `INSERT INTO agent_events (agent, kind, status, project_id, user_id, provider, model, ms, detail)
       VALUES ($1, $2, $3, $4, COALESCE($5::text, (SELECT user_id FROM projects WHERE id = $4)), $6, $7, $8, $9)`,
      [r.agent, r.kind, r.status, r.projectId, r.userId, r.provider ?? null, r.model ?? null, Math.min(r.ms, 2_147_483_647), r.detail?.slice(0, 300) ?? null],
    );
    // keep 14 days (checked at most once an hour per server)
    if (Date.now() - (g.__pmTracePruned ?? 0) > 3_600_000) {
      g.__pmTracePruned = Date.now();
      await exec(`DELETE FROM agent_events WHERE created_at < now() - interval '14 days'`);
    }
  } catch (err) {
    console.warn("[trace] could not save an agent event:", (err as Error).message);
  }
}
