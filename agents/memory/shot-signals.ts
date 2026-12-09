import "server-only";
import { exec, query } from "@backend/lib/db";
import { embed, relevanceFloor, toVector } from "@backend/lib/memory/embeddings";
import type { MediaKind } from "@agents/generators/common";

/**
 * Learned shot signals · long-term memory: the shots a user approved or asked to change, with an embedding of their
 * prompt (pgvector). Before a new shot is written, the closest REJECTED shots of this user (or anonymous project) are
 * recalled with the user's feedback, so the shot writer avoids looks the user already turned down — the shot-level
 * counterpart of memory_signals for animation components. Never blocks: every step fails open.
 */

/** cosine similarity a past shot needs before its feedback applies to a new one */
const SIMILAR = 0.45;

export interface ShotOwner {
  projectId: string;
  userId: string | null;
}

/** Record a shot's outcome. `feedback` is the user's reason for a rejection. */
export async function recordShotSignal(owner: ShotOwner, kind: MediaKind, outcome: "approved" | "rejected", prompt: string, feedback?: string): Promise<void> {
  try {
    const vec = (await embed([prompt]).catch(() => null))?.[0] ?? null;
    await exec(
      `INSERT INTO shot_signals (project_id, user_id, kind, outcome, prompt, feedback, embedding) VALUES ($1, $2, $3, $4, $5, $6, $7::halfvec)`,
      [owner.projectId, owner.userId, kind, outcome, prompt.slice(0, 2000), feedback?.slice(0, 500) ?? null, vec ? toVector(vec) : null],
    );
  } catch (e) {
    console.warn("[shot-signals] couldn't record:", (e as Error).message);
  }
}

/**
 * What to avoid for a new shot: the user's feedback on the rejected shots most similar to `draft` (the scene's
 * description). Short lines, at most `limit`.
 */
export async function avoidNotes(owner: ShotOwner, kind: MediaKind, draft: string, limit = 3): Promise<string[]> {
  try {
    const vec = (await embed([draft]).catch(() => null))?.[0];
    if (!vec) return [];
    // stricter than memory recall: only clearly similar shots carry their feedback over
    const floor = Math.max(relevanceFloor().vector, SIMILAR);
    const rows = await query<{ feedback: string; sim: number }>(
      `SELECT feedback, 1 - (embedding <=> $1::halfvec) AS sim FROM shot_signals
        WHERE outcome = 'rejected' AND kind = $2 AND feedback IS NOT NULL AND embedding IS NOT NULL
          AND ${owner.userId ? "user_id = $3" : "project_id = $3"}
        ORDER BY embedding <=> $1::halfvec LIMIT 12`,
      [toVector(vec), kind, owner.userId ?? owner.projectId],
    );
    const seen = new Set<string>();
    return rows
      .filter((r) => Number(r.sim) >= floor)
      .map((r) => r.feedback.replace(/\s+/g, " ").trim())
      .filter((f) => f && !seen.has(f.toLowerCase()) && seen.add(f.toLowerCase()))
      .slice(0, limit);
  } catch (e) {
    console.warn("[shot-signals] recall failed:", (e as Error).message);
    return [];
  }
}
