import "server-only";
import { query } from "@/lib/db";
import type { AdminUsers, UserUsage } from "./types";

/**
 * Per-user usage for the admin console. llm_usage / media_usage rows carry the user whose project the call was for
 * (set when the call is recorded, so it stays right even if the project is deleted later).
 */

type Row = { user_id: string | null; calls: number; tokens: number; input: number; output: number; cost: number };
type MediaRow = { user_id: string | null; generations: number; credits: number };

const LLM = (where: string) => `SELECT user_id, count(*)::int AS calls,
    coalesce(sum(input_tokens + output_tokens), 0)::float8 AS tokens,
    coalesce(sum(input_tokens), 0)::float8 AS input,
    coalesce(sum(output_tokens), 0)::float8 AS output,
    coalesce(sum(cost_usd), 0)::float8 AS cost
  FROM llm_usage WHERE ${where} GROUP BY user_id`;
const MEDIA = (where: string) => `SELECT user_id, count(*)::int AS generations, coalesce(sum(credits), 0)::float8 AS credits
  FROM media_usage WHERE ${where} GROUP BY user_id`;

const empty = (): UserUsage => ({ calls: 0, tokens: 0, input: 0, output: 0, costUsd: 0, generations: 0, credits: 0 });

function merge(llm: Row[], media: MediaRow[]): Map<string | null, UserUsage> {
  const out = new Map<string | null, UserUsage>();
  const get = (k: string | null) => out.get(k) ?? (out.set(k, empty()), out.get(k)!);
  for (const r of llm) Object.assign(get(r.user_id), { calls: r.calls, tokens: r.tokens, input: r.input, output: r.output, costUsd: Math.round(r.cost * 1e6) / 1e6 });
  for (const r of media) Object.assign(get(r.user_id), { generations: r.generations, credits: r.credits });
  return out;
}

export async function adminUsers(days: number): Promise<AdminUsers> {
  const since = `created_at >= date_trunc('day', now()) - make_interval(days => $1 - 1)`;
  const [users, llmToday, llmMonth, llmRange, mToday, mMonth, mRange, purposes, active] = await Promise.all([
    query<{ id: string; name: string; email: string; created_at: string; last_login_at: string | null; projects: number }>(
      `SELECT u.id, u.name, u.email, u.created_at, u.last_login_at,
              (SELECT count(*)::int FROM projects p WHERE p.user_id = u.id AND p.deleted_at IS NULL) AS projects
         FROM users u ORDER BY u.created_at`,
    ),
    query<Row>(LLM(`created_at >= date_trunc('day', now())`)),
    query<Row>(LLM(`created_at >= date_trunc('month', now())`)),
    query<Row>(LLM(since), [days]),
    query<MediaRow>(MEDIA(`created_at >= date_trunc('day', now())`)),
    query<MediaRow>(MEDIA(`created_at >= date_trunc('month', now())`)),
    query<MediaRow>(MEDIA(since), [days]),
    query<{ user_id: string; purpose: string; tokens: number; calls: number }>(
      `SELECT user_id, purpose, coalesce(sum(input_tokens + output_tokens), 0)::float8 AS tokens, count(*)::int AS calls
         FROM llm_usage WHERE user_id IS NOT NULL AND ${since} GROUP BY user_id, purpose ORDER BY tokens DESC`,
      [days],
    ),
    query<{ user_id: string; at: string }>(
      `SELECT user_id, max(at) AS at FROM (
         SELECT user_id, max(created_at) AS at FROM llm_usage WHERE user_id IS NOT NULL GROUP BY user_id
         UNION ALL SELECT user_id, max(created_at) FROM media_usage WHERE user_id IS NOT NULL GROUP BY user_id
       ) a GROUP BY user_id`,
    ),
  ]);
  const today = merge(llmToday, mToday);
  const month = merge(llmMonth, mMonth);
  const range = merge(llmRange, mRange);
  const lastActive = new Map(active.map((a) => [a.user_id, a.at]));
  return {
    days,
    users: users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      createdAt: u.created_at,
      lastLoginAt: u.last_login_at,
      lastActiveAt: lastActive.get(u.id) ?? null,
      projects: u.projects,
      today: today.get(u.id) ?? empty(),
      month: month.get(u.id) ?? empty(),
      range: range.get(u.id) ?? empty(),
      byPurpose: purposes.filter((p) => p.user_id === u.id).map((p) => ({ purpose: p.purpose, tokens: p.tokens, calls: p.calls })),
    })),
    unattributed: range.get(null) ?? empty(),
  };
}
