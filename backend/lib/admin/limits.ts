import "server-only";
import { exec, one, query } from "@/lib/db";
import type { LimitPeriod, LimitScope, TokenLimit } from "./types";

/**
 * Token limits (table token_limits): a cap on the tokens all models, one provider or one model may use per day or per
 * month. Checked before every model call (agents/llm.ts); the count is the usage table (llm_usage), so a limit set
 * mid-day counts what was already used today.
 */

interface Row {
  id: string;
  scope: LimitScope;
  target: string | null;
  period: LimitPeriod;
  max_tokens: number;
  enabled: boolean;
  used: number;
  resets_at: string;
}

const map = (r: Row): TokenLimit => ({
  id: r.id,
  scope: r.scope,
  target: r.target,
  period: r.period,
  maxTokens: r.max_tokens,
  enabled: r.enabled,
  used: r.used,
  resetsAt: r.resets_at,
});

/** every limit with its use in the current period (day / month, by the database clock) */
const SELECT = `
  SELECT l.id::text AS id, l.scope, l.target, l.period, l.max_tokens, l.enabled,
         date_trunc(l.period, now()) + ('1 ' || l.period)::interval AS resets_at,
         (SELECT coalesce(sum(u.input_tokens + u.output_tokens), 0)::float8 FROM llm_usage u
           WHERE u.created_at >= date_trunc(l.period, now())
             AND (l.scope = 'global' OR (l.scope = 'provider' AND u.provider = l.target) OR (l.scope = 'model' AND u.model = l.target))) AS used
    FROM token_limits l`;

export async function listLimits(): Promise<TokenLimit[]> {
  return (await query<Row>(`${SELECT} ORDER BY l.scope = 'global' DESC, l.scope, l.target, l.period`)).map(map);
}

const TTL_MS = 3_000;
const g = globalThis as { __pmLimits?: { at: number; limits: TokenLimit[] } | null };
const invalidate = () => (g.__pmLimits = null);

/** A model call that would go over a limit. */
export class TokenLimitReached extends Error {}

const describe = (l: TokenLimit) =>
  `${l.scope === "global" ? "all models" : l.scope === "provider" ? `the ${l.target} provider` : `the model ${l.target}`} (${l.maxTokens.toLocaleString("en")} tokens per ${l.period})`;

/** Throws TokenLimitReached when a call on this provider / model would go past an enabled limit. */
export async function checkLimits(provider: string, model: string): Promise<void> {
  let c = g.__pmLimits;
  if (!c || Date.now() - c.at > TTL_MS) {
    c = { at: Date.now(), limits: (await query<Row>(`${SELECT} WHERE l.enabled`)).map(map) };
    g.__pmLimits = c;
  }
  const hit = c.limits.find(
    (l) => (l.scope === "global" || (l.scope === "provider" && l.target === provider) || (l.scope === "model" && l.target === model)) && l.used >= l.maxTokens,
  );
  if (hit) {
    const resets = new Date(hit.resetsAt).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
    throw new TokenLimitReached(`The token limit for ${describe(hit)} has been reached. It resets ${resets}, or an admin can raise it.`);
  }
}

export class LimitError extends Error {}

export async function createLimit(l: { scope: LimitScope; target: string | null; period: LimitPeriod; maxTokens: number; enabled?: boolean }): Promise<TokenLimit> {
  const target = l.scope === "global" ? null : l.target;
  const row = await one<{ id: string }>(
    `INSERT INTO token_limits (scope, target, period, max_tokens, enabled) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (scope, COALESCE(target, ''), period) DO NOTHING RETURNING id::text AS id`,
    [l.scope, target, l.period, l.maxTokens, l.enabled ?? true],
  );
  invalidate();
  if (!row) throw new LimitError("There is already a limit for that, for the same period: edit it instead.");
  return (await listLimits()).find((x) => x.id === row.id)!;
}

export async function updateLimit(id: string, patch: { maxTokens?: number; enabled?: boolean }): Promise<TokenLimit | null> {
  await exec(
    `UPDATE token_limits SET max_tokens = coalesce($2, max_tokens), enabled = coalesce($3, enabled), updated_at = now() WHERE id = $1::bigint`,
    [id, patch.maxTokens ?? null, patch.enabled ?? null],
  );
  invalidate();
  return (await listLimits()).find((x) => x.id === id) ?? null;
}

export async function deleteLimit(id: string): Promise<boolean> {
  const n = await exec(`DELETE FROM token_limits WHERE id = $1::bigint`, [id]);
  invalidate();
  return n > 0;
}
