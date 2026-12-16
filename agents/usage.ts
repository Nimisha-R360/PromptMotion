import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { nanoid } from "nanoid";
import { exec, one, query } from "@backend/lib/db";
import type { PromptUsage, UsagePurpose, UsageSummary } from "@backend/lib/usage-types";
import { findLlm } from "@backend/lib/admin/catalog";
import type { AgentId } from "@backend/lib/agent-registry";

/**
 * Model usage tracking: every model call (cloud and local) is recorded in `llm_usage` with the tokens the provider
 * reported and what they cost. The studio shows the totals and what's left of the starting credit the user entered
 * (providers don't tell an app its balance), and each reply shows what its prompt used.
 *
 * Which project and prompt a call belongs to travels with the request (AsyncLocalStorage): routes wrap their work
 * in `trackPrompt` / `withUsage`, so the agents don't pass it through every function.
 */

/** Tokens one call used, as the provider reported them. */
export interface CallUsage {
  /** prompt tokens, cached ones included */
  input: number;
  cached: number;
  /** answer tokens, reasoning included */
  output: number;
}

/** USD per 1M tokens. */
interface Price {
  input: number;
  cached: number;
  output: number;
}

/**
 * From OpenAI's pricing page (developers.openai.com/api/docs/pricing): check it when adding a model or when prices
 * change. A dated snapshot (gpt-5-2025-08-07) uses its model's price.
 */
const PRICES: Record<string, Price> = {
  // checked 2026-12-14 (short-context rates: under 272K input tokens)
  "gpt-5.5": { input: 5, cached: 0.5, output: 30 },
  "gpt-5.4": { input: 2.5, cached: 0.25, output: 15 },
  "gpt-5.4-mini": { input: 0.75, cached: 0.075, output: 4.5 },
  "gpt-5.4-nano": { input: 0.2, cached: 0.02, output: 1.25 },
  // retired by OpenAI, kept for the cost of past calls
  "gpt-5": { input: 1.25, cached: 0.125, output: 10 },
  "gpt-5-mini": { input: 0.25, cached: 0.025, output: 2 },
};
/** A model missing from the list is counted at gpt-5.5's price and marked as an estimate (never as free). */
const FALLBACK: Price = PRICES["gpt-5.5"];

function priceOf(provider: string, model: string): { price: Price; priced: boolean } {
  if (provider === "local") return { price: { input: 0, cached: 0, output: 0 }, priced: true };
  for (const [name, price] of Object.entries(PRICES)) if (model === name || model.startsWith(`${name}-20`)) return { price, priced: true };
  return { price: FALLBACK, priced: false };
}

export function costOf(provider: string, model: string, u: CallUsage, catalogPrice?: Price | null): { cost: number; priced: boolean } {
  // the admin console's price for the model wins over the built-in list
  const { price, priced } = catalogPrice ? { price: catalogPrice, priced: true } : priceOf(provider, model);
  const cached = Math.min(u.cached, u.input);
  const cost = ((u.input - cached) * price.input + cached * price.cached + u.output * price.output) / 1_000_000;
  return { cost, priced };
}

// ───────────── which project / prompt a call belongs to ─────────────

interface UsageContext {
  projectId?: string;
  /** groups the calls of one prompt */
  turnId?: string;
  /** whose work it is when there is no project (e.g. character generation); else the project's owner */
  userId?: string;
  /** which service made the call (agents/services: "video", "character"): per-service quotas and cost */
  service?: string;
  /** which agent made the call (admin console · Agents) */
  agent?: AgentId;
}

declare global {
  var __pmUsageContext: AsyncLocalStorage<UsageContext> | undefined;
}
// one store per process, also across dev-server reloads of this module
const context = (globalThis.__pmUsageContext ??= new AsyncLocalStorage<UsageContext>());

/** The project (and prompt) the current model call belongs to, if any. */
export const usageContext = (): UsageContext | undefined => context.getStore();

/** Run `fn` with its model calls counted for this project (background work, e.g. memory). */
export function withUsage<T>(ctx: UsageContext, fn: () => Promise<T>): Promise<T> {
  return context.run({ ...context.getStore(), ...ctx }, fn);
}

/**
 * Run one prompt (a chat message, a redesign …): its model calls are grouped, and the newest assistant message it
 * added gets their sum as `meta.usage`, which the chat shows under the reply.
 */
export async function trackPrompt<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  const turnId = nanoid(16);
  const before = await one<{ id: string | null }>(`SELECT max(id)::text AS id FROM messages WHERE project_id = $1`, [projectId]).catch(() => null);
  try {
    return await withUsage({ projectId, turnId }, fn);
  } finally {
    await attachPromptUsage(projectId, turnId, before?.id ?? "0").catch((e) => console.warn("[usage] could not add usage to the reply:", (e as Error).message));
  }
}

/** Save one call. Never throws: counting must not break the request it counts. */
export async function recordUsage(call: { provider: string; model: string; purpose: UsagePurpose }, u: CallUsage): Promise<void> {
  const ctx = context.getStore();
  const entry = call.provider === "local" ? null : await findLlm(call.provider, call.model).catch(() => null);
  const catalogPrice =
    entry && entry.inputPrice != null && entry.outputPrice != null ? { input: entry.inputPrice, cached: entry.cachedPrice ?? entry.inputPrice, output: entry.outputPrice } : null;
  const { cost, priced } = costOf(call.provider, call.model, u, catalogPrice);
  try {
    await exec(
      `INSERT INTO llm_usage (project_id, turn_id, purpose, provider, model, input_tokens, cached_tokens, output_tokens, cost_usd, priced, user_id, agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::text, (SELECT user_id FROM projects WHERE id = $1)), $12)`,
      [ctx?.projectId ?? null, ctx?.turnId ?? null, call.purpose, call.provider, call.model, u.input, Math.min(u.cached, u.input), u.output, cost, priced, ctx?.userId ?? null, ctx?.agent ?? null],
    );
  } catch (e) {
    console.warn("[usage] could not record a model call:", (e as Error).message);
  }
}

async function attachPromptUsage(projectId: string, turnId: string, afterMessageId: string) {
  const sum = await one<{ calls: number; input: number; cached: number; output: number; cost: number; priced: boolean; provider: string; model: string }>(
    `SELECT count(*)::int AS calls,
            coalesce(sum(input_tokens), 0)::float8 AS input,
            coalesce(sum(cached_tokens), 0)::float8 AS cached,
            coalesce(sum(output_tokens), 0)::float8 AS output,
            coalesce(sum(cost_usd), 0)::float8 AS cost,
            coalesce(bool_and(priced), true) AS priced,
            (array_agg(provider ORDER BY id DESC))[1] AS provider,
            (array_agg(model ORDER BY id DESC))[1] AS model
       FROM llm_usage WHERE turn_id = $1`,
    [turnId],
  );
  if (!sum?.calls) return;
  const reply = await one<{ id: string }>(
    `SELECT id::text AS id FROM messages WHERE project_id = $1 AND role = 'assistant' AND id > $2::bigint ORDER BY id DESC LIMIT 1`,
    [projectId, afterMessageId],
  );
  if (!reply) return;
  const usage: PromptUsage = {
    provider: sum.provider,
    model: sum.model,
    calls: sum.calls,
    input: sum.input,
    cached: sum.cached,
    output: sum.output,
    total: sum.input + sum.output,
    costUsd: round(sum.cost),
    leftUsd: sum.provider === "local" ? null : await creditLeft(sum.provider),
    estimate: !sum.priced,
  };
  await exec(`UPDATE messages SET meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('usage', $2::jsonb) WHERE id = $1::bigint`, [reply.id, JSON.stringify(usage)]);
}

// ───────────── starting credit ─────────────

const creditKey = (provider: string) => `usage.credit.${provider}`;

/** The balance the user entered for a provider, and when (spending is counted from then). */
export async function getCredit(provider: string): Promise<{ usd: number; since: string } | null> {
  const row = await one<{ value: string }>(`SELECT value FROM app_settings WHERE key = $1`, [creditKey(provider)]);
  if (!row) return null;
  try {
    const v = JSON.parse(row.value) as { usd?: unknown; since?: unknown };
    return typeof v.usd === "number" && typeof v.since === "string" ? { usd: v.usd, since: v.since } : null;
  } catch {
    return null;
  }
}

/** Set the provider's balance as of now (null removes it). Spending is counted again from this moment. */
export async function setCredit(provider: string, usd: number | null): Promise<void> {
  if (usd == null) {
    await exec(`DELETE FROM app_settings WHERE key = $1`, [creditKey(provider)]);
    return;
  }
  // "since" comes from the database clock, the same clock that stamps each usage row
  await exec(
    `INSERT INTO app_settings (key, value) VALUES ($1, jsonb_build_object('usd', $2::float8, 'since', now())::text)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`,
    [creditKey(provider), usd],
  );
}

async function spentSince(provider: string, since: string | null): Promise<number> {
  const row = await one<{ cost: number }>(`SELECT coalesce(sum(cost_usd), 0)::float8 AS cost FROM llm_usage WHERE provider = $1 AND created_at >= $2`, [
    provider,
    since ?? new Date(0).toISOString(),
  ]);
  return row?.cost ?? 0;
}

async function creditLeft(provider: string): Promise<number | null> {
  const credit = await getCredit(provider);
  return credit ? round(credit.usd - (await spentSince(provider, credit.since))) : null;
}

// ───────────── totals ─────────────

/** Totals for a provider since its starting credit was set (or ever, without one). */
export async function usageSummary(provider: string, model: string): Promise<UsageSummary> {
  const credit = provider === "local" ? null : await getCredit(provider);
  const since = credit?.since ?? new Date(0).toISOString();
  const [totals, today, purposes] = await Promise.all([
    one<{ calls: number; prompts: number; input: number; cached: number; output: number; cost: number; prompt_cost: number; priced: boolean }>(
      `SELECT count(*)::int AS calls,
              count(DISTINCT turn_id)::int AS prompts,
              coalesce(sum(input_tokens), 0)::float8 AS input,
              coalesce(sum(cached_tokens), 0)::float8 AS cached,
              coalesce(sum(output_tokens), 0)::float8 AS output,
              coalesce(sum(cost_usd), 0)::float8 AS cost,
              coalesce(sum(cost_usd) FILTER (WHERE turn_id IS NOT NULL), 0)::float8 AS prompt_cost,
              coalesce(bool_and(priced), true) AS priced
         FROM llm_usage WHERE provider = $1 AND created_at >= $2`,
      [provider, since],
    ),
    one<{ tokens: number; cost: number }>(
      `SELECT coalesce(sum(input_tokens + output_tokens), 0)::float8 AS tokens, coalesce(sum(cost_usd), 0)::float8 AS cost
         FROM llm_usage WHERE provider = $1 AND created_at >= greatest($2::timestamptz, date_trunc('day', now()))`,
      [provider, since],
    ),
    query<{ purpose: UsageSummary["byPurpose"][number]["purpose"]; tokens: number; cost: number }>(
      `SELECT purpose, sum(input_tokens + output_tokens)::float8 AS tokens, sum(cost_usd)::float8 AS cost
         FROM llm_usage WHERE provider = $1 AND created_at >= $2 GROUP BY purpose ORDER BY cost DESC, tokens DESC`,
      [provider, since],
    ),
  ]);
  const t = totals ?? { calls: 0, prompts: 0, input: 0, cached: 0, output: 0, cost: 0, prompt_cost: 0, priced: true };
  const total = t.input + t.output;
  const leftUsd = credit ? round(credit.usd - t.cost) : null;
  const perToken = total > 0 && t.cost > 0 ? t.cost / total : null;
  const perPrompt = t.prompts > 0 && t.prompt_cost > 0 ? t.prompt_cost / t.prompts : null;
  return {
    provider,
    model,
    credit,
    spentUsd: round(t.cost),
    leftUsd,
    calls: t.calls,
    prompts: t.prompts,
    tokens: { input: t.input, cached: t.cached, output: t.output, total },
    today: { tokens: today?.tokens ?? 0, spentUsd: round(today?.cost ?? 0) },
    byPurpose: purposes.map((p) => ({ purpose: p.purpose, tokens: p.tokens, spentUsd: round(p.cost) })),
    estimate: !t.priced,
    estTokensLeft: leftUsd != null && perToken ? Math.max(0, Math.floor(leftUsd / perToken)) : null,
    estPromptsLeft: leftUsd != null && perPrompt ? Math.max(0, Math.floor(leftUsd / perPrompt)) : null,
  };
}

const round = (usd: number) => Math.round(usd * 1_000_000) / 1_000_000;
