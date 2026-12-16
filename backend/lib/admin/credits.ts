import "server-only";
import { exec, one } from "@/lib/db";
import type { CreditLimits, CreditStatus } from "./types";

/**
 * kie.ai credit limits, set in the admin console (app_settings `media.creditLimits`): for the whole team and for each
 * person, per day and per month, and for one AI video. Checked before anything paid starts on kie.ai (AI pictures and
 * videos, slide pictures and clips, characters); what has been spent comes from media_usage, where running tasks count
 * at their estimate. Also the balance below which the app warns that credits are running low.
 */

const KEY = "media.creditLimits";
export const DEFAULT_CREDIT_LIMITS: CreditLimits = { teamDay: null, teamMonth: null, personDay: null, personMonth: null, perVideo: null, lowBalance: 500 };

const limitValue = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null);

export async function getCreditLimits(): Promise<CreditLimits> {
  const row = await one<{ value: string }>(`SELECT value FROM app_settings WHERE key = $1`, [KEY]).catch(() => null);
  if (!row) return { ...DEFAULT_CREDIT_LIMITS };
  try {
    const v = JSON.parse(row.value) as Partial<Record<keyof CreditLimits, unknown>>;
    return {
      teamDay: limitValue(v.teamDay),
      teamMonth: limitValue(v.teamMonth),
      personDay: limitValue(v.personDay),
      personMonth: limitValue(v.personMonth),
      perVideo: limitValue(v.perVideo),
      lowBalance: limitValue(v.lowBalance),
    };
  } catch {
    return { ...DEFAULT_CREDIT_LIMITS };
  }
}

export async function saveCreditLimits(v: CreditLimits): Promise<CreditLimits> {
  const clean: CreditLimits = {
    teamDay: limitValue(v.teamDay),
    teamMonth: limitValue(v.teamMonth),
    personDay: limitValue(v.personDay),
    personMonth: limitValue(v.personMonth),
    perVideo: limitValue(v.perVideo),
    lowBalance: limitValue(v.lowBalance),
  };
  await exec(`INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`, [KEY, JSON.stringify(clean)]);
  return clean;
}

/** "1 credit", "2.5 credits": rounded down, so what's left is never overstated */
function credits(n: number) {
  const v = Math.max(0, Math.floor(n * 10) / 10);
  return `${v.toLocaleString("en")} ${v === 1 ? "credit" : "credits"}`;
}

export class CreditLimitError extends Error {
  readonly status = 402;
  readonly code = "credit_limit";
}

/**
 * Why `estimate` more credits can't be spent now (null: they can). `userId`: who is spending (their own limits);
 * `filmId`: the AI video it is for (its limit). With no estimate (the cost isn't known ahead), only a limit that has
 * already been reached stops it.
 */
export async function creditLimitReason(v: { userId: string | null; filmId?: string | null; estimate: number }): Promise<string | null> {
  const limits = await getCreditLimits();
  if (limits.teamDay === null && limits.teamMonth === null && limits.personDay === null && limits.personMonth === null && limits.perVideo === null) return null;
  const used = await one<{ team_day: number; team_month: number; person_day: number; person_month: number; video: number }>(
    `SELECT coalesce(sum(credits) FILTER (WHERE created_at >= date_trunc('day', now())), 0)::float8 AS team_day,
            coalesce(sum(credits) FILTER (WHERE created_at >= date_trunc('month', now())), 0)::float8 AS team_month,
            coalesce(sum(credits) FILTER (WHERE user_id = $1 AND created_at >= date_trunc('day', now())), 0)::float8 AS person_day,
            coalesce(sum(credits) FILTER (WHERE user_id = $1 AND created_at >= date_trunc('month', now())), 0)::float8 AS person_month,
            coalesce(sum(credits) FILTER (WHERE film_id = $2), 0)::float8 AS video
       FROM media_usage
      WHERE provider = 'kie' AND (created_at >= date_trunc('month', now()) OR film_id = $2)`,
    [v.userId, v.filmId ?? null],
  );
  const checks: [number | null, number, string][] = [
    [limits.teamDay, used?.team_day ?? 0, "the team's limit for today"],
    [limits.teamMonth, used?.team_month ?? 0, "the team's limit for this month"],
    [v.userId ? limits.personDay : null, used?.person_day ?? 0, "your limit for today"],
    [v.userId ? limits.personMonth : null, used?.person_month ?? 0, "your limit for this month"],
    [v.filmId ? limits.perVideo : null, used?.video ?? 0, "the limit for one AI video"],
  ];
  for (const [limit, spent, what] of checks) {
    if (limit === null) continue;
    const left = limit - spent;
    if (v.estimate > 0 ? spent + v.estimate <= limit : left > 0) continue;
    const What = `${what[0].toUpperCase()}${what.slice(1)}`;
    const why =
      left < 0.1
        ? `${What} (${credits(limit)}) has been used up.`
        : spent > 0
          ? `This needs about ${credits(v.estimate)}, but only ${credits(left)} of ${what} (${credits(limit)}) ${credits(left) === "1 credit" ? "is" : "are"} left.`
          : `This needs about ${credits(v.estimate)}, but ${what} is ${credits(limit)}.`;
    return `${why} An admin can change the limits in the Admin console, under Limits.`;
  }
  return null;
}

/** Throws a CreditLimitError when a limit stops this spend. */
export async function checkCreditLimits(v: { userId: string | null; filmId?: string | null; estimate: number }) {
  const reason = await creditLimitReason(v);
  if (reason) throw new CreditLimitError(reason);
}

/** The limits and what has been used of them (for the admin console); `balance`: the kie.ai balance, if known. */
export async function creditStatus(balance: number | null): Promise<CreditStatus> {
  const [limits, team, top] = await Promise.all([
    getCreditLimits(),
    one<{ day: number; month: number }>(
      `SELECT coalesce(sum(credits) FILTER (WHERE created_at >= date_trunc('day', now())), 0)::float8 AS day,
              coalesce(sum(credits), 0)::float8 AS month
         FROM media_usage WHERE provider = 'kie' AND created_at >= date_trunc('month', now())`,
    ),
    one<{ day_name: string | null; day: number | null; month_name: string | null; month: number | null }>(
      `WITH m AS (
         SELECT user_id, sum(credits) FILTER (WHERE created_at >= date_trunc('day', now()))::float8 AS day, sum(credits)::float8 AS month
           FROM media_usage WHERE provider = 'kie' AND user_id IS NOT NULL AND created_at >= date_trunc('month', now()) GROUP BY user_id)
       SELECT (SELECT u.name FROM m JOIN users u ON u.id = m.user_id WHERE m.day > 0 ORDER BY m.day DESC LIMIT 1) AS day_name,
              (SELECT max(day) FROM m) AS day,
              (SELECT u.name FROM m JOIN users u ON u.id = m.user_id ORDER BY m.month DESC LIMIT 1) AS month_name,
              (SELECT max(month) FROM m) AS month`,
    ),
  ]);
  return {
    limits,
    teamDay: team?.day ?? 0,
    teamMonth: team?.month ?? 0,
    topPersonDay: top?.day_name && top.day ? { name: top.day_name, credits: top.day } : null,
    topPersonMonth: top?.month_name && top.month ? { name: top.month_name, credits: top.month } : null,
    low: balance !== null && limits.lowBalance !== null && balance < limits.lowBalance,
  };
}
