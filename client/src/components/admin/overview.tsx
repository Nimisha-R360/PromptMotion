import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, BarChart3, CircleCheck, CircleSlash, OctagonX, Table2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PURPOSE_LABEL } from "@/lib/usage-format";
import type { AdminOverview } from "@backend/lib/admin/types";
import type { UsagePurpose } from "@backend/lib/usage-types";
import { fmtCost, fmtExact, fmtNum, LimitMeter, limitTitle, Panel, providerName, StatTile, timeAgo } from "./parts";

const RANGES = [7, 30, 90] as const;

/** Overview: headline numbers, tokens per day, usage by model and purpose, the limits at a glance and recent calls. */
export function OverviewTab({ data, days, onDays, onOpenLimits }: { data: AdminOverview; days: number; onDays: (d: number) => void; onOpenLimits: () => void }) {
  const avg = data.range.tokens / Math.max(1, data.days);
  const agentName = data.agent.provider === "local" ? "Local model" : `${providerName(data.agent.provider)} · ${data.agent.model}`;
  const blocked = data.limits.filter((l) => l.enabled && l.used >= l.maxTokens).length;

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Tokens today" value={fmtNum(data.today.tokens)} hint={`${fmtExact(data.today.calls)} model calls`} title={`${fmtExact(data.today.tokens)} tokens`} />
        <StatTile label="Tokens this month" value={fmtNum(data.month.tokens)} hint={`${fmtNum(data.month.input)} in · ${fmtNum(data.month.output)} out`} title={`${fmtExact(data.month.tokens)} tokens`} />
        <StatTile label="Spend this month" value={fmtCost(data.month.costUsd)} hint={`${fmtCost(data.range.costUsd)} in the last ${data.days} days`} />
        <StatTile label="Agents run on" value={data.agent.provider === "local" ? "Local" : providerName(data.agent.provider)} hint={<span title={agentName}>{data.agent.provider === "local" ? "free, on this server" : data.agent.model}</span>} />
      </div>

      <Panel
        title="Tokens per day"
        description={`${fmtNum(data.range.tokens)} tokens in the last ${data.days} days · ${fmtNum(avg)} a day on average`}
        action={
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
        }
      >
        <DailyChart daily={data.daily} />
      </Panel>

      <MediaPanel media={data.media} days={data.days} />

      <div className="grid gap-5 xl:grid-cols-[3fr_2fr]">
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
          <Empty text="Set a daily or monthly cap for all models, a provider or a single model." />
        )}
      </Panel>

      <Panel title="Recent model calls" description="The latest 25 calls, newest first">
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
                {data.recent.map((r) => (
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
          </div>
        ) : (
          <Empty text="No model calls yet." />
        )}
      </Panel>
    </div>
  );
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

// ───────────────────────── image & video (Kie.ai) ─────────────────────────

const fmtCredits = (n: number) => n.toLocaleString("en", { maximumFractionDigits: 2 });

/** Image / video generations on Kie.ai: the live credit balance, what was generated and what it cost in credits. */
function MediaPanel({ media, days }: { media: AdminOverview["media"]; days: number }) {
  const total = media.byModel.reduce((s, m) => s + m.generations, 0) || 1;
  return (
    <Panel title="Image & video · Kie.ai" description="Every image and video generation, and the credits Kie.ai charged for it. The balance is read live from Kie.ai.">
      <div className="grid grid-cols-2 gap-px border-b bg-border lg:grid-cols-4">
        <MiniStat
          label="Credit balance"
          value={media.credits == null ? "Unavailable" : fmtCredits(media.credits)}
          hint={media.credits == null ? media.creditsError : "live from Kie.ai"}
          tone={media.credits == null ? "warn" : undefined}
        />
        <MiniStat label="Generations today" value={fmtExact(media.today.generations)} hint={`${fmtExact(media.today.succeeded)} made · ${fmtExact(media.today.failed)} failed`} />
        <MiniStat label="Generations this month" value={fmtExact(media.month.generations)} hint={`${fmtExact(media.month.succeeded)} made · ${fmtExact(media.month.failed)} failed`} />
        <MiniStat label="Credits used this month" value={fmtCredits(media.month.credits)} hint={`${fmtCredits(media.range.credits)} in the last ${days} days`} />
      </div>
      {media.byModel.length ? (
        <ul className="flex flex-col border-b">
          {media.byModel.map((m) => (
            <li key={`${m.kind}:${m.model}`} className="flex flex-col gap-1.5 border-b px-4 py-2.5 last:border-0">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">
                  <span className="font-medium">{m.name ?? m.model}</span>
                  <span className="ml-1.5 text-xs text-muted-foreground">{m.kind === "image" ? "Image" : "Video"}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  <span className="font-medium text-foreground">{fmtExact(m.generations)}</span> {m.generations === 1 ? "generation" : "generations"} · {fmtExact(m.failed)} failed · {fmtCredits(m.credits)} credits
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary/80" style={{ width: `${Math.max(1, (m.generations / total) * 100)}%` }} />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="border-b px-4 py-6 text-center text-sm text-muted-foreground">No images or videos generated in the last {days} days.</p>
      )}
      {media.recent.length > 0 && (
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
              {media.recent.map((r) => (
                <tr key={r.id} className="border-b last:border-0 hover:bg-muted/40">
                  <td className="px-4 py-2 whitespace-nowrap text-muted-foreground" title={new Date(r.at).toLocaleString()}>
                    {timeAgo(r.at)}
                  </td>
                  <td className="max-w-56 truncate px-4 py-2">
                    <span className="text-muted-foreground">{r.kind === "image" ? "Image" : "Video"} · </span>
                    {r.model}
                  </td>
                  <td className="px-4 py-2">
                    <MediaStatus status={r.status} error={r.error} seconds={r.seconds} />
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap tabular-nums">{Math.round(r.elapsedMs / 1000)} s</td>
                  <td className="px-4 py-2 text-right tabular-nums">{fmtCredits(r.credits)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function MiniStat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "warn" }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 bg-card px-4 py-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={cn("text-lg font-semibold tabular-nums", tone === "warn" && "text-amber-600 dark:text-amber-400")}>{value}</span>
      {hint && (
        <span className="truncate text-xs text-muted-foreground" title={hint}>
          {hint}
        </span>
      )}
    </div>
  );
}

/** success / failed / stopped: always an icon and a word, never color alone */
function MediaStatus({ status, error, seconds }: { status: "success" | "failed" | "cancelled"; error: string | null; seconds: number | null }) {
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
      <OctagonX className="size-3.5 shrink-0" aria-hidden /> <span className="truncate">Failed{error ? `: ${error}` : ""}</span>
    </span>
  );
}
