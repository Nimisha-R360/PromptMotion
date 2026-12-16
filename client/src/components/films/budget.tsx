import { useState } from "react";
import { AlertTriangle, Loader2, RefreshCw, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { filmsApi, type KieStatus } from "@/lib/films-api";
import { cn } from "@/lib/utils";
import { creditsLabel, usd } from "@backend/lib/film/types";

export const STEP_LABEL: Record<string, string> = { look: "Cast", frame: "Frames", clip: "Clips", voice: "Voice", test: "Tests" };

/** "9,874 credits ($49.37)" */
export const balanceLabel = (credits: number) => `${Math.floor(credits).toLocaleString()} credits ($${usd(credits).toFixed(2)})`;

/** The team's kie.ai balance (shared by everyone) and what the app has spent. The key and the limits are set by an admin. */
export function KieBudget({ status, onChange, compact }: { status: KieStatus | null; onChange: (s: KieStatus) => void; compact?: boolean }) {
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      onChange(await filmsApi.kie());
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRefreshing(false);
    }
  };
  const low = !!status?.low;
  return (
    <div className={cn("flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm", compact && "py-1.5", low && "border-amber-500/50")}>
      <span className="flex min-w-0 flex-1 items-start gap-2">
        {low ? <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden /> : <Wallet className="mt-0.5 size-4 shrink-0 text-primary" />}
        {!status ? (
          <span className="text-muted-foreground">Checking kie.ai…</span>
        ) : !status.hasKey ? (
          <span className="text-muted-foreground">No kie.ai key yet. An admin can add it in the Admin console, under API keys.</span>
        ) : status.credits === null ? (
          <span className="text-destructive">{status.error ?? "Balance unknown"}</span>
        ) : (
          <span>
            kie.ai balance <b className={cn(low && "text-amber-600 dark:text-amber-400")}>{balanceLabel(status.credits)}</b>
            {low && <span className="text-amber-600 dark:text-amber-400"> · running low, ask an admin to top up</span>}
            {!compact && (
              <span className="text-muted-foreground">
                {" "}
                · spent by the app this week {creditsLabel(status.spent.last7days)}
                {status.spent.pending ? ` · ${status.spent.pending} still running` : ""}
              </span>
            )}
          </span>
        )}
      </span>
      {status?.hasKey && (
        <Button variant="ghost" size="icon-sm" className="ml-auto" onClick={refresh} disabled={refreshing} aria-label="Check the balance again" title="Check the balance again">
          {refreshing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
        </Button>
      )}
    </div>
  );
}
