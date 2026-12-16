import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, BarChart3, ChevronDown, CircleCheck, CircleSlash, Clapperboard, Loader2, MessageSquareText, OctagonX, Table2, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PURPOSE_LABEL } from "@/lib/usage-format";
import type { AdminOverview, MediaFeature, MediaUsageKind, MediaUsageStatus } from "@backend/lib/admin/types";
import { usd } from "@backend/lib/film/types";
import type { UsagePurpose } from "@backend/lib/usage-types";
import { fmtCost, fmtExact, fmtNum, LimitMeter, limitTitle, Panel, providerName, StatTile, timeAgo } from "./parts";

const RANGES = [7, 30, 90] as const;

type View = "text" | "media";
const VIEW_KEY = "pm:admin-overview-view";
const VIEWS: { id: View; label: string; icon: LucideIcon }[] = [
  { id: "text", label: "AI text", icon: MessageSquareText },
  { id: "media", label: "Pictures & videos", icon: Clapperboard },
];

/**
 * Overview: headline numbers for both kinds of spending, then one view at a time: AI text (tokens per day, by model and
 * purpose, token limits, recent calls) or pictures & videos (kie.ai: spend by feature and model, problems, recent).
 */
export function OverviewTab({ data, days, onDays, onOpenLimits }: { data: AdminOverview; days: number; onDays: (d: number) => void; onOpenLimits: () => void }) {
  const [view, setView] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === "media" ? "media" : "text"));
  const pick = (v: View) => {
    setView(v);
    localStorage.setItem(VIEW_KEY, v);
  };
  const agentName = data.agent.provider === "local" ? "Local model" : `${providerName(data.agent.provider)} · ${data.agent.model}`;
  const blocked = data.limits.filter((l) => l.enabled && l.used >= l.maxTokens).length;
  const media = data.media;
  const balance = balanceHint(media, data.credits.low);
  const problems = media.problems.length;
  /** a dot on a view that needs a look, and why */
  const alerts: Record<View, string | null> = {
    text: blocked ? `${blocked} token ${blocked === 1 ? "limit" : "limits"} reached` : null,
    media: data.credits.low ? "credits running low" : problems ? `${problems} ${problems === 1 ? "model" : "models"} with failures` : null,
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          label="AI text this month"
          value={fmtCost(data.month.costUsd)}
          hint={`${fmtNum(data.month.tokens)} tokens · ${fmtNum(data.today.tokens)} today`}
          title={`${fmtExact(data.month.tokens)} tokens this month`}
        />
        <StatTile
          label="Pictures & videos this month"
          value={dollars(media.month.credits)}
          hint={`${fmtCredits(media.month.credits)} credits · ${fmtExact(media.month.succeeded)} made${media.month.failed ? ` · ${fmtExact(media.month.failed)} failed` : ""}`}
          title="kie.ai credits, at 1 credit = $0.005"
        />
        <StatTile
          label="kie.ai balance"
          value={media.credits == null ? "Unavailable" : fmtCredits(Math.floor(media.credits))}
          hint={balance.hint}
          title={balance.title}
          tone={balance.warn ? "warn" : undefined}
        />
        <StatTile
          label="Agents run on"
          value={data.agent.provider === "local" ? "Local" : providerName(data.agent.provider)}
          hint={<span title={agentName}>{data.agent.provider === "local" ? "free, on this server" : data.agent.model}</span>}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="What to show" className="flex rounded-lg bg-muted p-0.5 text-sm">
          {VIEWS.map((v) => {
            const on = view === v.id;
            const alert = alerts[v.id];
            return (
              <button
                key={v.id}
                type="button"
                role="tab"
                id={`overview-tab-${v.id}`}
                aria-selected={on}
                aria-controls="overview-view"
                onClick={() => pick(v.id)}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors",
                  on ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <v.icon className="size-4" aria-hidden />
                {v.label}
                {alert && (
                  <>
                    <span className="size-1.5 rounded-full bg-amber-500" title={alert} aria-hidden />
                    <span className="sr-only">({alert})</span>
                  </>
                )}
              </button>
            );
          })}
        </div>
        <div role="radiogroup" aria-label="Range" className="flex rounded-lg bg-muted p-0.5 text-xs">
          {RANGES.map((r) => (
            <button
              key={r}
              role="radio"
              aria-checked={days === r}
              onClick={() => onDays(r)}
              className={cn("rounded-md px-2.5 py-1 transition-colors", days === r ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
            >
              {r} days
            </button>
          ))}
        </div>
      </div>

      <div role="tabpanel" id="overview-view" aria-labelledby={`overview-tab-${view}`} className="flex flex-col gap-5">
        {view === "text" ? <TextView data={data} onOpenLimits={onOpenLimits} /> : <MediaView media={media} credits={data.credits} days={data.days} onOpenLimits={onOpenLimits} />}
      </div>
    </div>
  );
}

/** AI text: tokens per day, by model and purpose, the token limits and the latest calls. */
function TextView({ data, onOpenLimits }: { data: AdminOverview; onOpenLimits: () => void }) {
  const avg = data.range.tokens / Math.max(1, data.days);
  const blocked = data.limits.filter((l) => l.enabled && l.used >= l.maxTokens).length;
  const recent = useFew(data.recent);
  return (
    <>
      <Panel title="Tokens per day" description={`${fmtNum(data.range.tokens)} tokens and ${fmtCost(data.range.costUsd)} in the last ${data.days} days · ${fmtNum(avg)} tokens a day on average`}>
        <DailyChart daily={data.daily} />
      </Panel>

      <div className="grid items-start gap-5 xl:grid-cols-[3fr_2fr]">
        <Panel title="Usage by model" description={`Last ${data.days} days`}>
          {data.byModel.length ? (
            <ShareTable
              rows={data.byModel.map((m) => ({
                key: `${m.provider}:${m.model}`,
                label: m.name ?? m.model,
                sub: `${providerName(m.provider)}${m.name ? ` · ${m.model}` : ""}`,
                tokens: m.tokens,
                calls: m.calls,
                cost: m.costUsd,
                estimate: m.estimate,
              }))}
            />
          ) : (
            <Empty text="No model calls in this period." />
          )}
        </Panel>
        <Panel title="What the tokens were for" description={`Last ${data.days} days`}>
          {data.byPurpose.length ? (
            <ShareTable
              rows={data.byPurpose.map((p) => ({
                key: p.purpose,
                label: PURPOSE_LABEL[p.purpose as UsagePurpose] ?? p.purpose,
                tokens: p.tokens,
                calls: p.calls,
                cost: p.costUsd,
              }))}
            />
          ) : (
            <Empty text="No model calls in this period." />
          )}
        </Panel>
      </div>

      <Panel
        title="Token limits"
        description={
          data.limits.length
            ? blocked
              ? `${blocked} ${blocked === 1 ? "limit is" : "limits are"} reached: those calls are blocked until it resets or you raise it.`
              : "Every enabled limit is checked before each model call."
            : "No limits yet: usage is unlimited."
        }
        action={
          <Button variant="outline" size="sm" onClick={onOpenLimits}>
            {data.limits.length ? "Manage" : "Add a limit"} <ArrowRight />
          </Button>
        }
      >
        {data.limits.length ? (
          <ul className="grid gap-x-6 gap-y-4 px-4 py-4 md:grid-cols-2">
            {data.limits.map((l) => (
              <li key={l.id} className="flex min-w-0 flex-col gap-1.5">
                <span className="flex items-center gap-2 text-sm">
                  <span className="truncate font-medium">{limitTitle(l)}</span>
                  <span className="text-xs text-muted-foreground">per {l.period}</span>
                </span>
                <LimitMeter limit={l} compact />
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-4 py-3 text-sm text-muted-foreground">Set a daily or monthly cap for all models, a provider or a single model.</p>
        )}
      </Panel>

      <Panel title="Recent model calls" description="The latest calls, newest first">
        {data.recent.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="px-4 py-2 font-normal">When</th>
                  <th className="px-4 py-2 font-normal">Model</th>
                  <th className="px-4 py-2 font-normal">For</th>
                  <th className="px-4 py-2 text-right font-normal">In</th>
                  <th className="px-4 py-2 text-right font-normal">Out</th>
                  <th className="px-4 py-2 text-right font-normal">Cost</th>
                </tr>
              </thead>
              <tbody>
                {recent.rows.map((r) => (
                  <tr key={r.id} className="border-b last:border-0 hover:bg-muted/40">
                    <td className="px-4 py-2 whitespace-nowrap text-muted-foreground" title={new Date(r.at).toLocaleString()}>
                      {timeAgo(r.at)}
                    </td>
                    <td className="max-w-56 truncate px-4 py-2">
                      <span className="text-muted-foreground">{providerName(r.provider)} · </span>
                      {r.model}
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap">{PURPOSE_LABEL[r.purpose as UsagePurpose] ?? r.purpose}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{fmtExact(r.input)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{fmtExact(r.output)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{fmtCost(r.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {recent.footer}
          </div>
        ) : (
          <Empty text="No model calls yet." />
        )}
      </Panel>
    </>
  );
}

const FEW = 8;
/** The first few rows, and a "Show all" button when there are more. */
function useFew<T>(rows: T[]) {
  const [all, setAll] = useState(false);
  const more = rows.length > FEW;
  return {
    rows: all || !more ? rows : rows.slice(0, FEW),
    footer: more ? (
      <div className="border-t px-4 py-1.5 text-center">
        <Button variant="ghost" size="sm" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${rows.length}`} <ChevronDown className={cn("transition-transform", all && "rotate-180")} />
        </Button>
      </div>
    ) : null,
  };
}

function Empty({ text }: { text: string }) {
  return <p className="px-4 py-8 text-center text-sm text-muted-foreground">{text}</p>;
}

/** Rows with their share of the tokens as a thin bar (one hue: magnitude, not identity). */
function ShareTable({ rows }: { rows: { key: string; label: string; sub?: string; tokens: number; calls: number; cost: number; estimate?: boolean }[] }) {
  const total = rows.reduce((s, r) => s + r.tokens, 0) || 1;
  return (
    <ul className="flex flex-col">
      {rows.map((r) => (
        <li key={r.key} className="flex flex-col gap-1.5 border-b px-4 py-2.5 last:border-0">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">
              <span className="font-medium">{r.label}</span>
              {r.sub && <span className="ml-1.5 text-xs text-muted-foreground">{r.sub}</span>}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              <span className="font-medium text-foreground">{fmtNum(r.tokens)}</span> tokens · {fmtExact(r.calls)} calls ·{" "}
              <span title={r.estimate ? "Some calls used a model without a price: estimated at GPT-5's price" : undefined}>
                {r.estimate ? "≈ " : ""}
                {fmtCost(r.cost)}
              </span>
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary/80" style={{ width: `${Math.max(1, (r.tokens / total) * 100)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

// ───────────────────────── tokens per day ─────────────────────────

const H = 220;
const PAD = { top: 12, right: 12, bottom: 26, left: 44 };

/** a round axis maximum and its ticks (0, ⅓, ⅔, max on 1/2/5 steps) */
function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}

const dayLabel = (d: string, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) => new Date(`${d}T00:00:00`).toLocaleDateString("en", opts);

function DailyChart({ daily }: { daily: AdminOverview["daily"] }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, [asTable]);

  const ticks = useMemo(() => niceTicks(Math.max(0, ...daily.map((d) => d.tokens))), [daily]);
  const top = ticks[ticks.length - 1];
  const plotW = Math.max(10, width - PAD.left - PAD.right);
  const plotH = H - PAD.top - PAD.bottom;
  const slot = plotW / Math.max(1, daily.length);
  const barW = Math.max(2, Math.min(28, slot - 2));
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH;
  const every = Math.max(1, Math.ceil(daily.length / Math.max(2, Math.floor(plotW / 64))));
  const empty = daily.every((d) => d.tokens === 0);
  const h = hover != null ? daily[hover] : null;

  return (
    <div className="flex flex-col gap-2 px-4 pt-3 pb-4">
      <div className="flex justify-end">
        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setAsTable((t) => !t)} aria-pressed={asTable}>
          {asTable ? <BarChart3 /> : <Table2 />} {asTable ? "Show chart" : "Show as table"}
        </Button>
      </div>
      {asTable ? (
        <div className="max-h-72 overflow-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-card">
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="px-3 py-2 font-normal">Day</th>
                <th className="px-3 py-2 text-right font-normal">Tokens</th>
                <th className="px-3 py-2 text-right font-normal">In</th>
                <th className="px-3 py-2 text-right font-normal">Out</th>
                <th className="px-3 py-2 text-right font-normal">Calls</th>
                <th className="px-3 py-2 text-right font-normal">Cost</th>
              </tr>
            </thead>
            <tbody>
              {[...daily].reverse().map((d) => (
                <tr key={d.day} className="border-b last:border-0">
                  <td className="px-3 py-1.5">{dayLabel(d.day, { weekday: "short", month: "short", day: "numeric" })}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtExact(d.tokens)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtExact(d.input)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtExact(d.output)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtExact(d.calls)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{fmtCost(d.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div ref={wrap} className="relative" onPointerLeave={() => setHover(null)}>
          <svg width={width} height={H} role="img" aria-label={`Tokens per day, last ${daily.length} days`} className="block">
            {/* recessive grid and y labels */}
            {ticks.map((t) => (
              <g key={t}>
                <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className={t === 0 ? "stroke-border" : "stroke-border/60"} strokeDasharray={t === 0 ? undefined : "2 4"} />
                <text x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[10px] tabular-nums">
                  {fmtNum(t)}
                </text>
              </g>
            ))}
            {daily.map((d, i) => {
              const cx = PAD.left + slot * i + slot / 2;
              const bh = d.tokens > 0 ? Math.max(2, (d.tokens / top) * plotH) : 0;
              const x0 = cx - barW / 2;
              const y0 = PAD.top + plotH;
              const r = Math.min(4, barW / 2, bh);
              return (
                <g key={d.day}>
                  {bh > 0 && (
                    // rounded data end (top), square at the baseline
                    <path
                      d={`M${x0},${y0} V${y0 - bh + r} Q${x0},${y0 - bh} ${x0 + r},${y0 - bh} H${x0 + barW - r} Q${x0 + barW},${y0 - bh} ${x0 + barW},${y0 - bh + r} V${y0} Z`}
                      className={cn("fill-primary transition-opacity", hover != null && hover !== i && "opacity-45")}
                    />
                  )}
                  {i % every === 0 || i === daily.length - 1 ? (
                    <text x={cx} y={H - 8} textAnchor="middle" className="fill-muted-foreground text-[10px]">
                      {dayLabel(d.day)}
                    </text>
                  ) : null}
                  {/* hit target: the whole day column */}
                  <rect x={PAD.left + slot * i} y={PAD.top} width={slot} height={plotH} fill="transparent" onPointerEnter={() => setHover(i)} />
                </g>
              );
            })}
          </svg>
          {empty && <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">No model calls in this period.</p>}
          {h && hover != null && (
            <div
              role="tooltip"
              className="pointer-events-none absolute top-1 z-10 w-48 -translate-x-1/2 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg"
              style={{ left: Math.min(width - 100, Math.max(100, PAD.left + slot * hover + slot / 2)) }}
            >
              <p className="mb-1 font-medium">{dayLabel(h.day, { weekday: "long", month: "short", day: "numeric" })}</p>
              <p className="flex justify-between gap-2">
                <span className="text-muted-foreground">Tokens</span>
                <span className="font-medium tabular-nums">{fmtExact(h.tokens)}</span>
              </p>
              <p className="flex justify-between gap-2">
                <span className="text-muted-foreground">In / out</span>
                <span className="tabular-nums">
                  {fmtNum(h.input)} / {fmtNum(h.output)}
                </span>
              </p>
              <p className="flex justify-between gap-2">
                <span className="text-muted-foreground">Calls</span>
                <span className="tabular-nums">{fmtExact(h.calls)}</span>
              </p>
              <p className="flex justify-between gap-2">
                <span className="text-muted-foreground">Cost</span>
                <span className="tabular-nums">{fmtCost(h.costUsd)}</span>
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ───────────────────────── pictures & videos (kie.ai) ─────────────────────────

const fmtCredits = (n: number) => n.toLocaleString("en", { maximumFractionDigits: 2 });
const dollars = (credits: number) => `$${usd(credits).toFixed(2)}`;
const KIND_LABEL: Record<MediaUsageKind, string> = { image: "Image", video: "Video", audio: "Voice" };
const daysText = (n: number) => (n === 1 ? "day" : `${n} days`);

/** Under the balance: how long it lasts at the recent rate (amber when low or under a week). */
function balanceHint(media: AdminOverview["media"], low: boolean): { hint: string; title?: string; warn: boolean } {
  if (media.credits == null) return { hint: media.creditsError ?? "can't be read right now", warn: true };
  const r = media.runway;
  const title = `${fmtCredits(r.perDay)} credits a day over the last ${daysText(r.basisDays)}`;
  if (r.days == null) return { hint: low ? "running low" : `nothing spent in the last ${daysText(r.basisDays)}`, warn: low };
  const d = Math.floor(r.days);
  const left = r.days < 1 ? "less than a day left" : r.days >= 365 ? "over a year left" : `about ${d} ${d === 1 ? "day" : "days"} left`;
  return { hint: low ? `running low · ${left}` : `${left} · ${Math.round(r.perDay).toLocaleString("en")} a day`, title, warn: low || r.days < 7 };
}

/** Pictures & videos: a low-balance warning, spend by feature and by model, problems, and the latest generations. */
function MediaView({ media, credits, days, onOpenLimits }: { media: AdminOverview["media"]; credits: AdminOverview["credits"]; days: number; onOpenLimits: () => void }) {
  return (
    <>
      {credits.low && media.credits != null && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-sm">
          <AlertTriangle className="size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
          <span className="min-w-0 flex-1">
            Credits are running low: {fmtCredits(media.credits)} left, below your warning level of {fmtCredits(credits.limits.lowBalance ?? 0)}. Top up on kie.ai.
          </span>
          <Button variant="ghost" size="sm" onClick={onOpenLimits}>
            Warning level <ArrowRight />
          </Button>
        </div>
      )}
      <div className="grid items-start gap-5 xl:grid-cols-[2fr_3fr]">
        <FeaturePanel media={media} days={days} />
        <MediaModelsPanel media={media} days={days} />
      </div>
      <ProblemsPanel media={media} days={days} />
      <MediaRecentPanel media={media} />
    </>
  );
}

/** What each kie.ai model made over the range, and what it cost. */
function MediaModelsPanel({ media, days }: { media: AdminOverview["media"]; days: number }) {
  const total = media.byModel.reduce((s, m) => s + m.credits, 0);
  return (
    <Panel title="Usage by model · kie.ai" description={`Last ${days} days · ${fmtExact(media.range.succeeded)} made, ${fmtExact(media.range.failed)} failed`}>
      {media.byModel.length ? (
        <ul className="flex flex-col">
          {media.byModel.map((m) => (
            <li key={`${m.kind}:${m.model}`} className="flex flex-col gap-1.5 border-b px-4 py-2.5 last:border-0">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">
                  <span className="font-medium">{m.name ?? m.model}</span>
                  <span className="ml-1.5 text-xs text-muted-foreground">{KIND_LABEL[m.kind]}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  <span className="font-medium text-foreground">{fmtCredits(m.credits)}</span> credits · {fmtExact(m.succeeded)} made
                  {m.failed > 0 ? ` · ${fmtExact(m.failed)} failed` : ""}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary/80" style={{ width: `${total > 0 ? Math.max(1, (m.credits / total) * 100) : 0}%` }} />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Empty text={`Nothing made in the last ${days} days.`} />
      )}
    </Panel>
  );
}

/** The latest kie.ai generations, newest first. */
function MediaRecentPanel({ media }: { media: AdminOverview["media"] }) {
  const recent = useFew(media.recent);
  return (
    <Panel title="Recent pictures, videos & voices" description="The latest generations, newest first">
      {media.recent.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="px-4 py-2 font-normal">When</th>
                <th className="px-4 py-2 font-normal">Model</th>
                <th className="px-4 py-2 font-normal">Result</th>
                <th className="px-4 py-2 text-right font-normal">Took</th>
                <th className="px-4 py-2 text-right font-normal">Credits</th>
              </tr>
            </thead>
            <tbody>
              {recent.rows.map((r) => (
                <tr key={r.id} className="border-b last:border-0 hover:bg-muted/40">
                  <td className="px-4 py-2 whitespace-nowrap text-muted-foreground" title={new Date(r.at).toLocaleString()}>
                    {timeAgo(r.at)}
                  </td>
                  <td className="max-w-56 truncate px-4 py-2">
                    <span className="text-muted-foreground">{KIND_LABEL[r.kind]} · </span>
                    {r.model}
                  </td>
                  <td className="px-4 py-2">
                    <MediaStatus status={r.status} refused={r.refused} error={r.error} seconds={r.seconds} />
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap tabular-nums">{r.elapsedMs > 0 ? `${Math.round(r.elapsedMs / 1000)} s` : <span className="text-muted-foreground" title="Not recorded">–</span>}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{fmtCredits(r.credits)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {recent.footer}
        </div>
      ) : (
        <Empty text="Nothing made yet." />
      )}
    </Panel>
  );
}

/** running / success / failed / refused / stopped: always an icon and a word, never color alone */
function MediaStatus({ status, refused, error, seconds }: { status: MediaUsageStatus; refused: boolean; error: string | null; seconds: number | null }) {
  if (status === "running")
    return (
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" aria-hidden /> Running · estimate
      </span>
    );
  if (status === "success")
    return (
      <span className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
        <CircleCheck className="size-3.5" aria-hidden /> Made{seconds ? ` · ${seconds.toFixed(1)} s clip` : ""}
      </span>
    );
  if (status === "cancelled")
    return (
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        <CircleSlash className="size-3.5" aria-hidden /> Stopped
      </span>
    );
  return (
    <span className="flex max-w-72 items-center gap-1 text-xs text-red-500" title={error ?? undefined}>
      <OctagonX className="size-3.5 shrink-0" aria-hidden /> <span className="truncate">{refused ? "Refused" : "Failed"}{error ? `: ${error}` : ""}</span>
    </span>
  );
}

const FEATURE: Record<MediaFeature, { label: string; help: string }> = {
  slides: { label: "Slides", help: "Pictures and clips made for slides" },
  characters: { label: "Characters", help: "Character and product pictures" },
  pictures: { label: "AI pictures", help: "Pictures made in Image mode" },
  videos: { label: "AI videos", help: "Shots, clips and voice-overs made in Video mode" },
};

/** What kie.ai credits went on, by feature, over the range. */
function FeaturePanel({ media, days }: { media: AdminOverview["media"]; days: number }) {
  const total = media.byFeature.reduce((s, f) => s + f.credits, 0);
  return (
    <Panel title="Spend by feature · kie.ai" description={`Last ${days} days · ${fmtCredits(total)} credits in all, about ${dollars(total)}`}>
      <ul className="flex flex-col">
        {media.byFeature.map((f) => {
          const share = total > 0 ? f.credits / total : 0;
          return (
            <li key={f.feature} className="flex flex-col gap-1.5 border-b px-4 py-2.5 last:border-0">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="font-medium">{FEATURE[f.feature].label}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  <span className="font-medium text-foreground">{fmtCredits(f.credits)}</span> credits · {dollars(f.credits)} · {Math.round(share * 100)}%
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
                <span className="min-w-0 truncate" title={FEATURE[f.feature].help}>
                  {FEATURE[f.feature].help}
                </span>
                <span className="shrink-0 tabular-nums">
                  {fmtExact(f.generations)} {f.generations === 1 ? "generation" : "generations"}
                  {f.failed > 0 ? ` · ${fmtExact(f.failed)} failed` : ""}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary/80" style={{ width: `${share > 0 ? Math.max(1, share * 100) : 0}%` }} />
              </div>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

/** Models whose requests were refused or failed over the range, the most problems first. */
function ProblemsPanel({ media, days }: { media: AdminOverview["media"]; days: number }) {
  return (
    <Panel
      title="Failed or refused · kie.ai"
      description={`Last ${days} days · Refused: kie.ai didn't start it, so nothing was charged. Failed: it started but didn't finish.`}
    >
      {media.problems.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs whitespace-nowrap text-muted-foreground">
                <th className="w-full px-4 py-2 font-normal">Model</th>
                <th className="px-4 py-2 text-right font-normal">Requests</th>
                <th className="px-4 py-2 text-right font-normal">Refused</th>
                <th className="px-4 py-2 text-right font-normal">Failed</th>
                <th className="px-4 py-2 text-right font-normal">Fail rate</th>
              </tr>
            </thead>
            <tbody>
              {media.problems.map((p) => {
                const rate = (p.refused + p.failed) / Math.max(1, p.requests);
                return (
                  <Fragment key={`${p.kind}:${p.model}`}>
                    <tr>
                      <td className="max-w-48 px-4 pt-2">
                        <div className="truncate font-medium">{p.name ?? p.model}</div>
                        <div className="truncate text-xs text-muted-foreground">
                          {KIND_LABEL[p.kind]}
                          {p.name ? ` · ${p.model}` : ""}
                        </div>
                      </td>
                      <td className="px-4 pt-2 text-right align-top tabular-nums">{fmtExact(p.requests)}</td>
                      <td className="px-4 pt-2 text-right align-top tabular-nums">{fmtExact(p.refused)}</td>
                      <td className="px-4 pt-2 text-right align-top tabular-nums">{fmtExact(p.failed)}</td>
                      <td className={cn("px-4 pt-2 text-right align-top tabular-nums", rate >= 0.2 && "font-medium text-red-500")}>{Math.round(rate * 100)}%</td>
                    </tr>
                    <tr className="border-b last:border-0">
                      <td colSpan={5} className="max-w-0 px-4 pt-1 pb-2.5">
                        <div className="truncate text-xs text-muted-foreground" title={p.lastError ?? undefined}>
                          <span title={new Date(p.lastAt).toLocaleString()}>Latest, {timeAgo(p.lastAt)}:</span> <span className="text-foreground">{p.lastError ?? "no message"}</span>
                        </div>
                      </td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty text={`Nothing failed or was refused in the last ${days} days.`} />
      )}
    </Panel>
  );
}
