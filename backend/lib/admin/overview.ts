import "server-only";
import { one, query } from "@/lib/db";
import { activeCloud, getLlmSettings } from "@agents/llm-providers";
import { kieCredits } from "@agents/generators/kie";
import { allModels } from "./catalog";
import { creditStatus } from "./credits";
import { listLimits } from "./limits";
import { MEDIA_FEATURES, type AdminOverview, type MediaFeature, type MediaOverview, type MediaTotals, type MediaUsageKind, type UsageTotals } from "./types";

const TOTALS = `count(*)::int AS calls,
  coalesce(sum(input_tokens), 0)::float8 AS input,
  coalesce(sum(cached_tokens), 0)::float8 AS cached,
  coalesce(sum(output_tokens), 0)::float8 AS output,
  coalesce(sum(cost_usd), 0)::float8 AS cost`;

type TotalsRow = { calls: number; input: number; cached: number; output: number; cost: number };
const totals = (r: TotalsRow | null): UsageTotals => ({
  calls: r?.calls ?? 0,
  input: r?.input ?? 0,
  cached: r?.cached ?? 0,
  output: r?.output ?? 0,
  tokens: (r?.input ?? 0) + (r?.output ?? 0),
  costUsd: Math.round((r?.cost ?? 0) * 1e6) / 1e6,
});

const MEDIA_TOTALS = `count(*)::int AS generations,
  count(*) FILTER (WHERE status = 'success')::int AS succeeded,
  count(*) FILTER (WHERE status = 'failed')::int AS failed,
  coalesce(sum(credits), 0)::float8 AS credits`;
const mediaTotals = (r: MediaTotals | null): MediaTotals => ({ generations: r?.generations ?? 0, succeeded: r?.succeeded ?? 0, failed: r?.failed ?? 0, credits: r?.credits ?? 0 });

/** Generations on Kie.ai (slides, characters, AI pictures and videos) and the live credit balance. */
async function mediaOverview(days: number, nameOf: (kind: string, model: string) => string | null): Promise<MediaOverview> {
  const since = `date_trunc('day', now()) - make_interval(days => $1 - 1)`;
  const [balance, rate, today, month, range, byFeature, byModel, problems, recent] = await Promise.all([
    kieCredits(),
    // the last 7 days' spending, and how many days the record goes back (a newer record is averaged over fewer days)
    one<{ spent: number; age: number | null }>(
      `SELECT coalesce(sum(credits) FILTER (WHERE created_at >= now() - interval '7 days'), 0)::float8 AS spent,
              (extract(epoch FROM now() - min(created_at)) / 86400)::float8 AS age
         FROM media_usage`,
    ),
    one<MediaTotals>(`SELECT ${MEDIA_TOTALS} FROM media_usage WHERE created_at >= date_trunc('day', now())`),
    one<MediaTotals>(`SELECT ${MEDIA_TOTALS} FROM media_usage WHERE created_at >= date_trunc('month', now())`),
    one<MediaTotals>(`SELECT ${MEDIA_TOTALS} FROM media_usage WHERE created_at >= ${since}`, [days]),
    query<{ feature: MediaFeature } & MediaTotals>(`SELECT feature, ${MEDIA_TOTALS} FROM media_usage WHERE created_at >= ${since} GROUP BY feature`, [days]),
    query<{ kind: MediaUsageKind; model: string } & MediaTotals>(
      `SELECT kind, model, ${MEDIA_TOTALS} FROM media_usage WHERE created_at >= ${since} GROUP BY kind, model ORDER BY count(*) DESC`,
      [days],
    ),
    // refused: failed before a task existed (kie.ai didn't start it); failed: started, didn't finish
    query<{ kind: MediaUsageKind; model: string; requests: number; refused: number; failed: number; last_error: string | null; last_at: string }>(
      `SELECT kind, model, count(*)::int AS requests,
              count(*) FILTER (WHERE status = 'failed' AND task_id IS NULL)::int AS refused,
              count(*) FILTER (WHERE status = 'failed' AND task_id IS NOT NULL)::int AS failed,
              (array_agg(error ORDER BY created_at DESC, id DESC) FILTER (WHERE status = 'failed'))[1] AS last_error,
              max(created_at) FILTER (WHERE status = 'failed') AS last_at
         FROM media_usage WHERE created_at >= ${since}
        GROUP BY kind, model HAVING count(*) FILTER (WHERE status = 'failed') > 0
        ORDER BY count(*) FILTER (WHERE status = 'failed') DESC, max(created_at) FILTER (WHERE status = 'failed') DESC`,
      [days],
    ),
    query<MediaOverview["recent"][number] & { elapsed_ms: number }>(
      `SELECT id::text AS id, created_at AS at, kind, model, status, (status = 'failed' AND task_id IS NULL) AS refused, credits::float8 AS credits, seconds, elapsed_ms, error
         FROM media_usage ORDER BY created_at DESC, id DESC LIMIT 25`,
    ),
  ]);
  const basisDays = Math.min(7, Math.max(1, Math.ceil(rate?.age ?? 1)));
  const perDay = (rate?.spent ?? 0) / basisDays;
  return {
    credits: balance.credits,
    ...(balance.error ? { creditsError: balance.error } : {}),
    runway: { perDay: Math.round(perDay * 100) / 100, basisDays, days: balance.credits != null && perDay > 0 ? balance.credits / perDay : null },
    today: mediaTotals(today),
    month: mediaTotals(month),
    range: mediaTotals(range),
    byFeature: MEDIA_FEATURES.map((feature) => ({ feature, ...mediaTotals(byFeature.find((f) => f.feature === feature) ?? null) })),
    byModel: byModel.map((m) => ({ ...mediaTotals(m), kind: m.kind, model: m.model, name: nameOf(m.kind, m.model) })),
    problems: problems.map((p) => ({ kind: p.kind, model: p.model, name: nameOf(p.kind, p.model), requests: p.requests, refused: p.refused, failed: p.failed, lastError: p.last_error, lastAt: p.last_at })),
    recent: recent.map((r) => ({ id: r.id, at: r.at, kind: r.kind, model: r.model, status: r.status, refused: r.refused, credits: r.credits, seconds: r.seconds, elapsedMs: r.elapsed_ms, error: r.error })),
  };
}

/** Everything the admin console's overview shows, for the last `days` days (today included). */
export async function adminOverview(days: number): Promise<AdminOverview> {
  const since = `date_trunc('day', now()) - make_interval(days => $1 - 1)`;
  const [today, month, range, daily, byModel, byPurpose, recent, limits, models, settings, cloud] = await Promise.all([
    one<TotalsRow>(`SELECT ${TOTALS} FROM llm_usage WHERE created_at >= date_trunc('day', now())`),
    one<TotalsRow>(`SELECT ${TOTALS} FROM llm_usage WHERE created_at >= date_trunc('month', now())`),
    one<TotalsRow>(`SELECT ${TOTALS} FROM llm_usage WHERE created_at >= ${since}`, [days]),
    query<{ day: string; input: number; output: number; cost: number; calls: number }>(
      `SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
              coalesce(sum(u.input_tokens), 0)::float8 AS input,
              coalesce(sum(u.output_tokens), 0)::float8 AS output,
              coalesce(sum(u.cost_usd), 0)::float8 AS cost,
              count(u.id)::int AS calls
         FROM generate_series(${since}, date_trunc('day', now()), interval '1 day') AS d(day)
         LEFT JOIN llm_usage u ON u.created_at >= d.day AND u.created_at < d.day + interval '1 day'
        GROUP BY d.day ORDER BY d.day`,
      [days],
    ),
    query<{ provider: string; model: string; calls: number; tokens: number; cost: number; priced: boolean }>(
      `SELECT provider, model, count(*)::int AS calls, coalesce(sum(input_tokens + output_tokens), 0)::float8 AS tokens,
              coalesce(sum(cost_usd), 0)::float8 AS cost, bool_and(priced) AS priced
         FROM llm_usage WHERE created_at >= ${since} GROUP BY provider, model ORDER BY tokens DESC`,
      [days],
    ),
    query<{ purpose: string; calls: number; tokens: number; cost: number }>(
      `SELECT purpose, count(*)::int AS calls, coalesce(sum(input_tokens + output_tokens), 0)::float8 AS tokens, coalesce(sum(cost_usd), 0)::float8 AS cost
         FROM llm_usage WHERE created_at >= ${since} GROUP BY purpose ORDER BY tokens DESC`,
      [days],
    ),
    query<{ id: string; at: string; provider: string; model: string; purpose: string; input: number; output: number; cost: number; project_id: string | null }>(
      `SELECT id::text AS id, created_at AS at, provider, model, purpose, input_tokens AS input, output_tokens AS output, cost_usd::float8 AS cost, project_id
         FROM llm_usage ORDER BY id DESC LIMIT 25`,
    ),
    listLimits(),
    allModels(),
    getLlmSettings(),
    activeCloud(),
  ]);
  const nameOf = (provider: string, model: string) => models.find((m) => m.kind === "llm" && m.provider === provider && m.modelId === model)?.name ?? null;
  const media = await mediaOverview(days, (kind, model) => models.find((m) => m.kind === kind && m.modelId === model)?.name ?? null);
  return {
    days,
    today: totals(today),
    month: totals(month),
    range: totals(range),
    daily: daily.map((d) => ({ day: d.day, tokens: d.input + d.output, input: d.input, output: d.output, costUsd: d.cost, calls: d.calls })),
    byModel: byModel.map((m) => ({ provider: m.provider, model: m.model, name: nameOf(m.provider, m.model), calls: m.calls, tokens: m.tokens, costUsd: m.cost, estimate: !m.priced })),
    byPurpose: byPurpose.map((p) => ({ purpose: p.purpose, calls: p.calls, tokens: p.tokens, costUsd: p.cost })),
    recent: recent.map((r) => ({ id: r.id, at: r.at, provider: r.provider, model: r.model, purpose: r.purpose, input: r.input, output: r.output, costUsd: r.cost, projectId: r.project_id })),
    limits,
    agent: { provider: settings.provider, model: cloud?.model ?? "local", effort: settings.effort },
    media,
    credits: await creditStatus(media.credits),
  };
}
