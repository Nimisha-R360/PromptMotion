import "server-only";
import { exec, one } from "@backend/lib/db";

/**
 * Run state · short-term memory (agent-service.png): each step's output is checkpointed under a run id, kept 7 days.
 * A run id is derived from WHAT the run works on (e.g. the project's state for an endplay), so running the same work
 * again — after a crash, a Stop or a dropped connection — resumes after the last finished step instead of starting
 * over (and never pays twice for a step that finished). Outputs must be JSON.
 */

export interface RunState {
  runId: string;
  /** the step's stored output, or run + store it */
  step<T>(name: string, fn: () => Promise<T>): Promise<T>;
  /** a stored output without running anything */
  peek<T>(name: string): Promise<T | null>;
}

export function runState(runId: string, projectId: string | null = null): RunState {
  return {
    runId,
    async step<T>(name: string, fn: () => Promise<T>): Promise<T> {
      const hit = await one<{ output: T }>(`SELECT output FROM run_steps WHERE run_id = $1 AND step = $2 AND expires_at > now()`, [runId, name]);
      if (hit) return hit.output;
      const output = await fn();
      await exec(
        `INSERT INTO run_steps (run_id, step, project_id, output) VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (run_id, step) DO UPDATE SET output = excluded.output, created_at = now(), expires_at = now() + interval '7 days'`,
        [runId, name, projectId, JSON.stringify(output ?? null)],
      );
      if (Math.random() < 0.02) void pruneRunState();
      return output;
    },
    async peek<T>(name: string): Promise<T | null> {
      return (await one<{ output: T }>(`SELECT output FROM run_steps WHERE run_id = $1 AND step = $2 AND expires_at > now()`, [runId, name]))?.output ?? null;
    },
  };
}

/** Drop expired checkpoints (also run opportunistically on writes). */
export async function pruneRunState(): Promise<number> {
  return exec(`DELETE FROM run_steps WHERE expires_at <= now()`).catch((e) => {
    console.warn("[run-state] prune failed:", (e as Error).message);
    return 0;
  });
}
