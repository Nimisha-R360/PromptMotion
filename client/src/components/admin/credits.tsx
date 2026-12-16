import { useState } from "react";
import { AlertTriangle, CircleCheck, Loader2, OctagonX } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { adminApi } from "@/lib/admin-api";
import type { CreditLimits, CreditStatus } from "@backend/lib/admin/types";
import { usd } from "@backend/lib/film/types";
import { Panel } from "./parts";

const fmt = (n: number) => Math.round(n).toLocaleString("en");
const dollars = (credits: number) => `$${usd(credits).toFixed(2)}`;

type Field = keyof CreditLimits;
const ROWS: { field: Field; label: string; help: string }[] = [
  { field: "teamDay", label: "Whole team, per day", help: "Everything made on kie.ai today, by everyone." },
  { field: "teamMonth", label: "Whole team, per month", help: "Everything made on kie.ai this month, by everyone." },
  { field: "personDay", label: "Each person, per day", help: "The same limit for everyone, counted per person." },
  { field: "personMonth", label: "Each person, per month", help: "The same limit for everyone, counted per person." },
  { field: "perVideo", label: "Each AI video", help: "One AI video or set of AI pictures: all its steps and redos together." },
  { field: "lowBalance", label: "Warn when the balance is below", help: "Shown here and on everyone's balance card, so someone tops up in time." },
];

/** the used amount a limit is compared with, and how to say it */
function usedOf(field: Field, s: CreditStatus): { used: number; text: string } | null {
  if (field === "teamDay") return { used: s.teamDay, text: `${fmt(s.teamDay)} used today` };
  if (field === "teamMonth") return { used: s.teamMonth, text: `${fmt(s.teamMonth)} used this month` };
  if (field === "personDay") return s.topPersonDay ? { used: s.topPersonDay.credits, text: `Most today: ${s.topPersonDay.name}, ${fmt(s.topPersonDay.credits)}` } : { used: 0, text: "Nobody has used any today" };
  if (field === "personMonth") return s.topPersonMonth ? { used: s.topPersonMonth.credits, text: `Most this month: ${s.topPersonMonth.name}, ${fmt(s.topPersonMonth.credits)}` } : { used: 0, text: "Nobody has used any this month" };
  return null;
}

/** how many credit limits are used up (for the nav badge) */
export function creditLimitsReached(s: CreditStatus): number {
  return (["teamDay", "teamMonth", "personDay", "personMonth"] as const).filter((f) => {
    const limit = s.limits[f];
    const u = usedOf(f, s);
    return limit !== null && u !== null && u.used >= limit;
  }).length;
}

const toText = (v: number | null) => (v === null ? "" : String(v));
const toValue = (t: string): number | null | "bad" => {
  const v = t.trim().replace(/,/g, "");
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= 10_000_000 ? n : "bad";
};

/**
 * kie.ai credit limits: for the team and for each person, per day and per month, for one AI video, and the balance to
 * warn at. Checked on the server before anything paid starts.
 */
export function CreditLimitsPanel({ status, onSaved }: { status: CreditStatus; onSaved: () => void }) {
  const initial = Object.fromEntries(ROWS.map((r) => [r.field, toText(status.limits[r.field])])) as Record<Field, string>;
  const [draft, setDraft] = useState(initial);
  const [shown, setShown] = useState(status.limits);
  const [busy, setBusy] = useState(false);
  // new limits from the server (saved here or elsewhere) replace the form when nothing is being edited
  const changed = ROWS.some((r) => draft[r.field] !== toText(shown[r.field]));
  if (status.limits !== shown && !changed) {
    setShown(status.limits);
    setDraft(initial);
  }
  const values = Object.fromEntries(ROWS.map((r) => [r.field, toValue(draft[r.field])])) as Record<Field, number | null | "bad">;
  const bad = ROWS.filter((r) => values[r.field] === "bad");

  const save = async () => {
    if (bad.length) return;
    setBusy(true);
    try {
      await adminApi.saveCreditLimits(values as CreditLimits);
      toast.success("Credit limits saved. They apply right away.");
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      title="kie.ai credits"
      description="Caps on what kie.ai can spend (pictures, videos and voices), checked before anything paid starts. Tasks still running count at their estimate. Leave a box empty for no limit. 1 credit = $0.005."
      action={
        <div className="flex items-center gap-2">
          {changed && (
            <Button variant="ghost" size="sm" onClick={() => setDraft(Object.fromEntries(ROWS.map((r) => [r.field, toText(status.limits[r.field])])) as Record<Field, string>)} disabled={busy}>
              Undo changes
            </Button>
          )}
          <Button size="sm" onClick={() => void save()} disabled={!changed || busy || bad.length > 0}>
            {busy && <Loader2 className="animate-spin" />} Save limits
          </Button>
        </div>
      }
    >
      <ul className="flex flex-col">
        {ROWS.map((r) => {
          const v = values[r.field];
          const limit = status.limits[r.field];
          const u = usedOf(r.field, status);
          const pct = limit && u ? u.used / limit : 0;
          const state = !limit || !u ? null : pct >= 1 ? "reached" : pct >= 0.8 ? "near" : "ok";
          const id = `credit-${r.field}`;
          return (
            <li key={r.field} className="grid gap-x-4 gap-y-1.5 border-b px-4 py-3 last:border-0 sm:grid-cols-[minmax(0,1fr)_minmax(0,220px)]">
              <div className="min-w-0">
                <label htmlFor={id} className="text-sm font-medium">
                  {r.label}
                </label>
                <p className="text-xs text-muted-foreground">{r.help}</p>
                {u && (
                  <p
                    className={cn(
                      "mt-1 flex items-center gap-1 text-xs",
                      state === "reached" ? "text-red-500" : state === "near" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground",
                    )}
                  >
                    {state === "reached" ? <OctagonX className="size-3.5" aria-hidden /> : state === "near" ? <AlertTriangle className="size-3.5" aria-hidden /> : state === "ok" ? <CircleCheck className="size-3.5" aria-hidden /> : null}
                    {u.text}
                    {state === "reached" ? ": limit reached, paid steps are refused" : state === "near" ? ": near the limit" : ""}
                  </p>
                )}
                {r.field === "lowBalance" && status.low && (
                  <p className="mt-1 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
                    <AlertTriangle className="size-3.5" aria-hidden /> The balance is below this now
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-1">
                <div className="relative">
                  <Input
                    id={id}
                    inputMode="numeric"
                    value={draft[r.field]}
                    onChange={(e) => setDraft({ ...draft, [r.field]: e.target.value })}
                    placeholder="No limit"
                    aria-invalid={v === "bad"}
                    className="pr-16 tabular-nums"
                    disabled={busy}
                  />
                  <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">credits</span>
                </div>
                <span className={cn("text-xs", v === "bad" ? "text-destructive" : "text-muted-foreground")}>
                  {v === "bad" ? "Enter a number above 0, or leave it empty." : typeof v === "number" ? `About ${dollars(v)}` : r.field === "lowBalance" ? "No warning" : "No limit"}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
