import "server-only";
import { randomBytes } from "node:crypto";
import { exec, one } from "@/lib/db";
import { publish } from "@/lib/events";

/**
 * Confirm tokens (AgentDesign/09 · Human in the loop). A paid or destructive action the agent proposes is not run:
 * it becomes a single-use token, shown in the chat as a confirm card with what it does and what it costs. Only the
 * user's Confirm button (POST /api/projects/:id/confirm/:token) runs it — no chat message, memory, upload or tool
 * output can, because none of them can call that route with the token.
 *
 * Paid actions skip the card only when the user's CURRENT message asks for exactly that action and the estimate is at
 * most AUTO_APPROVE_CREDITS (default 20). Destructive actions always ask.
 */

export const CONFIRM_TTL_MINUTES = 10;
export const AUTO_APPROVE_CREDITS = Number(process.env.AUTO_APPROVE_CREDITS ?? 20);

export type ConfirmAction = "generate_media" | "delete_slide" | "generate_shot";

export interface Confirmation {
  token: string;
  projectId: string;
  userId: string | null;
  action: ConfirmAction;
  args: Record<string, unknown>;
  summary: string;
  estimate: number | null;
  expiresAt: string;
}

/** Whether a paid action may run without a card: the user asked for it in this message, and it costs little. */
export const mayAutoRun = (estimate: number | null, askedNow: boolean) => askedNow && estimate != null && estimate <= AUTO_APPROVE_CREDITS;

export async function createConfirmation(c: Omit<Confirmation, "token" | "expiresAt">): Promise<Confirmation> {
  const token = randomBytes(18).toString("base64url");
  const expires = new Date(Date.now() + CONFIRM_TTL_MINUTES * 60_000);
  await exec(
    `INSERT INTO confirmations (token, project_id, user_id, action, args, summary, estimate, expires_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)`,
    [token, c.projectId, c.userId, c.action, JSON.stringify(c.args), c.summary, c.estimate, expires],
  );
  const conf = { ...c, token, expiresAt: expires.toISOString() };
  await publish({ projectId: c.projectId, userId: c.userId, type: "confirm.required", data: { token, action: c.action, summary: c.summary, estimate: c.estimate, expiresAt: conf.expiresAt } });
  return conf;
}

export class ConfirmError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Use a token: valid, unused, not expired, for this project — and, when it was made for a user, the same user. Atomic:
 * two clicks (or two tabs) can't both run it.
 */
export async function consumeConfirmation(token: string, projectId: string, userId: string | null): Promise<Confirmation> {
  const row = await one<{ token: string; project_id: string; user_id: string | null; action: ConfirmAction; args: Record<string, unknown>; summary: string; estimate: string | null; expires_at: string }>(
    `UPDATE confirmations SET used_at = now()
      WHERE token = $1 AND project_id = $2 AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > now()
        AND (user_id IS NULL OR user_id = $3)
      RETURNING *`,
    [token, projectId, userId],
  );
  if (!row) {
    const known = await one<{ used_at: string | null; cancelled_at: string | null; expires_at: string }>(`SELECT used_at, cancelled_at, expires_at FROM confirmations WHERE token = $1 AND project_id = $2`, [token, projectId]);
    if (!known) throw new ConfirmError(404, "not_found", "This confirmation doesn't exist.");
    if (known.used_at) throw new ConfirmError(409, "already_used", "This was already confirmed.");
    if (known.cancelled_at) throw new ConfirmError(409, "cancelled", "This was cancelled.");
    if (new Date(known.expires_at) <= new Date()) throw new ConfirmError(410, "expired", "This confirmation expired: ask again.");
    throw new ConfirmError(403, "forbidden", "This confirmation belongs to someone else.");
  }
  return {
    token: row.token,
    projectId: row.project_id,
    userId: row.user_id,
    action: row.action,
    args: row.args,
    summary: row.summary,
    estimate: row.estimate == null ? null : Number(row.estimate),
    expiresAt: row.expires_at,
  };
}

/** The Cancel button: the token can no longer be used. */
export async function cancelConfirmation(token: string, projectId: string): Promise<boolean> {
  return (await exec(`UPDATE confirmations SET cancelled_at = now() WHERE token = $1 AND project_id = $2 AND used_at IS NULL AND cancelled_at IS NULL`, [token, projectId])) > 0;
}

/** Record on the chat card what happened, so it shows "Confirmed" / "Cancelled" instead of its buttons. */
export async function markConfirmCard(projectId: string, token: string, state: "confirmed" | "cancelled") {
  await exec(
    `UPDATE messages SET meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('resolved', $3::text)
      WHERE project_id = $1 AND kind = 'confirm' AND meta->>'token' = $2`,
    [projectId, token, state],
  );
}
