import { AlertTriangle, CircleCheck, OctagonX } from "lucide-react";
import { cn } from "@/lib/utils";
import type { TokenLimit } from "@backend/lib/admin/types";

/** Shared pieces of the admin console. */

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
/** 8,412 · 41.2K · 2.4M */
export const fmtNum = (n: number) => (Math.abs(n) >= 10_000 ? compact.format(n) : Math.round(n).toLocaleString("en"));
export const fmtExact = (n: number) => Math.round(n).toLocaleString("en");
export function fmtCost(v: number) {
  if (v === 0) return "$0.00";
  if (v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
export function timeAgo(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
export function resetsIn(iso: string) {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "resets now";
  const h = ms / 3_600_000;
  if (h < 1) return `resets in ${Math.max(1, Math.round(ms / 60_000))}m`;
  if (h < 48) return `resets in ${Math.round(h)}h`;
  return `resets in ${Math.round(h / 24)} days`;
}

/** On/off switch (role="switch"). */
export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "bg-primary" : "bg-muted-foreground/30",
      )}
    >
      <span className={cn("inline-block size-4 rounded-full bg-background shadow transition-transform", checked ? "translate-x-[18px]" : "translate-x-0.5")} />
    </button>
  );
}

/** A headline number. */
export function StatTile({ label, value, hint, title, tone }: { label: string; value: string; hint?: React.ReactNode; title?: string; tone?: "warn" }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card px-4 py-3.5" title={title}>
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={cn("text-2xl leading-tight font-semibold tracking-tight tabular-nums", tone === "warn" && "text-amber-600 dark:text-amber-400")}>{value}</span>
      {hint && <span className="truncate text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

/** A panel with a title row. */
export function Panel({ title, description, action, children, className }: { title: string; description?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("flex min-w-0 flex-col rounded-xl border bg-card", className)} aria-label={title}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-medium">{title}</h2>
          {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
        </div>
        {action}
      </header>
      <div className="min-w-0 flex-1">{children}</div>
    </section>
  );
}

/** ok · near (≥ 80 %) · reached (≥ 100 %, calls are blocked) — always with an icon and a word, never color alone. */
export function limitState(l: Pick<TokenLimit, "used" | "maxTokens" | "enabled">) {
  const pct = l.maxTokens > 0 ? l.used / l.maxTokens : 0;
  if (!l.enabled) return { pct, state: "off" as const };
  return { pct, state: pct >= 1 ? ("reached" as const) : pct >= 0.8 ? ("near" as const) : ("ok" as const) };
}

export function LimitMeter({ limit, compact: small }: { limit: TokenLimit; compact?: boolean }) {
  const { pct, state } = limitState(limit);
  const bar = state === "reached" ? "bg-red-500" : state === "near" ? "bg-amber-500" : state === "off" ? "bg-muted-foreground/40" : "bg-primary";
  const Icon = state === "reached" ? OctagonX : state === "near" ? AlertTriangle : CircleCheck;
  const word = state === "reached" ? "Limit reached: calls are blocked" : state === "near" ? "Near the limit" : state === "off" ? "Off: not enforced" : "Within the limit";
  return (
    <div className="flex flex-col gap-1.5">
      <div
        className={cn("relative w-full overflow-hidden rounded-full bg-muted", small ? "h-1.5" : "h-2")}
        role="meter"
        aria-valuemin={0}
        aria-valuemax={limit.maxTokens}
        aria-valuenow={Math.min(limit.used, limit.maxTokens)}
        aria-label="Tokens used"
      >
        <div className={cn("h-full rounded-full transition-[width] duration-500", bar)} style={{ width: `${Math.min(100, pct * 100)}%` }} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs">
        <span className="tabular-nums">
          <span className="font-medium">{fmtNum(limit.used)}</span>
          <span className="text-muted-foreground"> / {fmtNum(limit.maxTokens)} tokens · {Math.round(pct * 100)}%</span>
        </span>
        <span className={cn("flex items-center gap-1", state === "reached" ? "text-red-500" : state === "near" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}>
          <Icon className="size-3.5" aria-hidden />
          {word}
          {!small && state !== "off" && <span className="text-muted-foreground">· {resetsIn(limit.resetsAt)}</span>}
        </span>
      </div>
    </div>
  );
}

export const limitTitle = (l: Pick<TokenLimit, "scope" | "target">) => (l.scope === "global" ? "All models" : l.scope === "provider" ? `Provider · ${l.target}` : `Model · ${l.target}`);

export const PROVIDER_NAME: Record<string, string> = { local: "Local", anthropic: "Anthropic", openai: "OpenAI", groq: "Groq", google: "Google", kling: "Kling", elevenlabs: "ElevenLabs", kie: "Kie.ai" };
export const providerName = (p: string) => PROVIDER_NAME[p] ?? p.charAt(0).toUpperCase() + p.slice(1);
