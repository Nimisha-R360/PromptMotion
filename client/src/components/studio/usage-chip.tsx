import { useEffect, useState } from "react";
import { Loader2, Wallet } from "lucide-react";
import { toast } from "sonner";
import type { UsageSummary } from "@backend/lib/usage-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { BILLING_HINT, fmtTokens, fmtUsd, PROVIDER_LABEL, PURPOSE_LABEL } from "@/lib/usage-format";

/**
 * Header chip for a cloud model: money left of the starting credit (or spent, before one is set). Opens the usage
 * details: tokens used, today, what each part of the app used, and the starting-credit field.
 * Hidden on the local model (it's free).
 */
export function UsageChip({ provider, refreshKey }: { provider: string | undefined; refreshKey: string }) {
  const cloud = !!provider && provider !== "local";
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [open, setOpen] = useState(false);

  // after every AI action (and once more a little later: memory work runs just after a reply)
  useEffect(() => {
    if (!cloud) return;
    const load = () => api.usage().then(setUsage).catch(() => {});
    load();
    const later = setTimeout(load, 10_000);
    return () => clearTimeout(later);
  }, [cloud, provider, refreshKey]);
  useEffect(() => {
    if (open && cloud) api.usage().then(setUsage).catch(() => {});
  }, [open, cloud]);

  if (!cloud || !usage || usage.provider !== provider) return null;
  const left = usage.leftUsd;
  const low = usage.credit && left != null && left < usage.credit.usd * 0.2;
  const out = left != null && left <= 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="AI usage"
          title={left != null ? "Credit left and tokens used" : "Money spent and tokens used: set your balance to see what's left"}
          className={cn(
            "hidden h-8 items-center gap-1.5 rounded-full border px-3 text-xs text-muted-foreground tabular-nums hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:flex",
            low && "border-amber-500/50 text-amber-700 dark:text-amber-300",
            out && "border-destructive/60 text-destructive",
          )}
        >
          <Wallet className="size-3.5" />
          {left != null ? `${fmtUsd(left)} left` : `${fmtUsd(usage.spentUsd)} used`}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <UsageDetails usage={usage} onChange={setUsage} />
      </PopoverContent>
    </Popover>
  );
}

function UsageDetails({ usage, onChange }: { usage: UsageSummary; onChange: (u: UsageSummary) => void }) {
  const name = PROVIDER_LABEL[usage.provider] ?? usage.provider;
  const { credit, leftUsd, tokens } = usage;
  const pct = credit && credit.usd > 0 ? Math.min(100, (usage.spentUsd / credit.usd) * 100) : 0;
  const since = credit ? new Date(credit.since).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : null;
  const [value, setValue] = useState(credit ? String(credit.usd) : "");
  const [saving, setSaving] = useState(false);

  const save = async (usd: number | null) => {
    setSaving(true);
    try {
      const u = await api.setCredit(usd);
      onChange(u);
      setValue(usd == null ? "" : String(usd));
      toast.success(usd == null ? "Starting credit removed" : `Counting from now: ${fmtUsd(usd)}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const amount = Number(value);
  const valid = value.trim() !== "" && Number.isFinite(amount) && amount >= 0;

  return (
    <div className="flex flex-col gap-3">
      <div>
        <p className="flex items-baseline justify-between gap-2">
          <span className="font-semibold">{name} usage</span>
          <span className="truncate text-xs text-muted-foreground">{usage.model}</span>
        </p>
        <p className="text-xs text-muted-foreground">{since ? `since ${since}` : "all time"}</p>
      </div>

      {credit ? (
        <div className="flex flex-col gap-1.5">
          <Progress value={pct} className={cn("h-1.5", leftUsd != null && leftUsd <= 0 && "[&>[data-slot=progress-indicator]]:bg-destructive")} />
          <Row label="Spent" value={`${fmtUsd(usage.spentUsd)} of ${fmtUsd(credit.usd)}`} />
          <Row label="Left" value={fmtUsd(leftUsd ?? 0)} strong />
          <p className="text-right text-[11px] text-muted-foreground">
            {usage.estTokensLeft != null
              ? `≈ ${fmtTokens(usage.estTokensLeft)} tokens${usage.estPromptsLeft != null ? ` · ≈ ${usage.estPromptsLeft.toLocaleString("en")} prompts` : ""} at your average so far`
              : "Tokens left appear after your first prompt"}
          </p>
        </div>
      ) : (
        <Row label="Spent" value={fmtUsd(usage.spentUsd)} strong />
      )}

      <div className="flex flex-col gap-1 border-t pt-3">
        <Row label="Tokens used" value={fmtTokens(tokens.total)} strong />
        <p className="text-right text-[11px] text-muted-foreground tabular-nums">
          {fmtTokens(tokens.input)} in{tokens.cached ? ` (${fmtTokens(tokens.cached)} cached)` : ""} · {fmtTokens(tokens.output)} out
        </p>
        <Row label="Today" value={`${fmtTokens(usage.today.tokens)} tokens · ${fmtUsd(usage.today.spentUsd)}`} />
        <Row label="Requests" value={`${usage.calls.toLocaleString("en")} calls · ${usage.prompts.toLocaleString("en")} prompts`} />
      </div>

      {usage.byPurpose.length > 0 && (
        <div className="flex flex-col gap-1 border-t pt-3">
          {usage.byPurpose.map((p) => (
            <Row key={p.purpose} label={PURPOSE_LABEL[p.purpose] ?? p.purpose} value={`${fmtTokens(p.tokens)} · ${fmtUsd(p.spentUsd)}`} />
          ))}
        </div>
      )}

      <form
        className="flex flex-col gap-1.5 border-t pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void save(amount);
        }}
      >
        <label htmlFor="pm-credit" className="text-xs font-medium">
          Your {name} balance right now (USD)
        </label>
        <div className="flex gap-1.5">
          <Input id="pm-credit" type="number" inputMode="decimal" min={0} step="0.01" placeholder="20.00" value={value} onChange={(e) => setValue(e.target.value)} className="h-8" />
          <Button type="submit" size="sm" className="h-8" disabled={!valid || saving}>
            {saving && <Loader2 className="animate-spin" />} Save
          </Button>
        </div>
        <p className="text-[11px] leading-snug text-muted-foreground">
          {name} doesn&apos;t tell apps your balance. Copy it from {BILLING_HINT[usage.provider] ?? "your account's billing page"}; spending is counted from the moment you save.
          {credit && (
            <>
              {" "}
              <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => void save(null)} disabled={saving}>
                Remove
              </button>
            </>
          )}
        </p>
      </form>

      {usage.estimate && (
        <p className="text-[11px] leading-snug text-amber-700 dark:text-amber-300/90">
          {usage.model} isn&apos;t in the app&apos;s price list, so its costs are estimates (counted at gpt-5.5&apos;s price).
        </p>
      )}
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <p className="flex items-baseline justify-between gap-3 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("tabular-nums", strong && "text-sm font-semibold text-foreground")}>{value}</span>
    </p>
  );
}
