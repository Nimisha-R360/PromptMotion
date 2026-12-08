import { useState } from "react";
import { KeyRound, Loader2, RefreshCw, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { filmsApi, type KieStatus } from "@/lib/films-api";
import { cn } from "@/lib/utils";
import { creditsLabel, usd } from "@backend/lib/film/types";

export const STEP_LABEL: Record<string, string> = { look: "Cast", frame: "Frames", clip: "Clips", voice: "Voice", test: "Tests" };

/** "9,874 credits ($49.37)" */
export const balanceLabel = (credits: number) => `${Math.floor(credits).toLocaleString()} credits ($${usd(credits).toFixed(2)})`;

/** The team's kie.ai balance (shared by everyone) and what the app has spent; the key is set here. */
export function KieBudget({ status, onChange, compact }: { status: KieStatus | null; onChange: (s: KieStatus) => void; compact?: boolean }) {
  const [open, setOpen] = useState(false);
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
  const low = status?.credits !== null && status?.credits !== undefined && status.credits < 500;
  return (
    <div className={cn("flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm", compact && "py-1.5")}>
      <span className="flex min-w-0 flex-1 items-start gap-2">
        <Wallet className="mt-0.5 size-4 shrink-0 text-primary" />
        {!status ? (
          <span className="text-muted-foreground">Checking kie.ai…</span>
        ) : !status.hasKey ? (
          <span className="text-muted-foreground">No kie.ai key yet</span>
        ) : status.credits === null ? (
          <span className="text-destructive">{status.error ?? "Balance unknown"}</span>
        ) : (
          <span>
            kie.ai balance <b className={cn(low && "text-destructive")}>{balanceLabel(status.credits)}</b>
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
      <span className="ml-auto flex items-center gap-1">
        {status?.hasKey && (
          <Button variant="ghost" size="icon-sm" onClick={refresh} disabled={refreshing} aria-label="Check the balance again" title="Check the balance again">
            {refreshing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          </Button>
        )}
        <Button variant={status?.hasKey ? "ghost" : "default"} size="sm" onClick={() => setOpen(true)}>
          <KeyRound /> {status?.hasKey ? "Key" : "Add kie.ai key"}
        </Button>
      </span>
      <KeyDialog open={open} onOpenChange={setOpen} status={status} onSaved={onChange} />
    </div>
  );
}

function KeyDialog({ open, onOpenChange, status, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; status: KieStatus | null; onSaved: (s: KieStatus) => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (value: string) => {
    setBusy(true);
    try {
      const s = await filmsApi.saveKieKey(value);
      onSaved(s);
      setKey("");
      onOpenChange(false);
      toast.success(value ? `Key saved. Balance: ${balanceLabel(s.credits ?? 0)}` : "Key removed");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>kie.ai API key</DialogTitle>
          <DialogDescription>
            One key for every image, video and voice model. It’s kept on the server and never shown again. The whole team shares its balance.
            {status?.source === "env" && " (Right now the key comes from the server's KIE_API_KEY setting.)"}
          </DialogDescription>
        </DialogHeader>
        <Input type="password" autoComplete="off" placeholder={status?.hasKey ? "Paste a new key to replace it" : "Paste the key from kie.ai/api-key"} value={key} onChange={(e) => setKey(e.target.value)} />
        <DialogFooter>
          {status?.source === "app" && (
            <Button variant="destructive" onClick={() => save("")} disabled={busy}>
              Remove key
            </Button>
          )}
          <Button onClick={() => save(key.trim())} disabled={busy || !key.trim()}>
            {busy && <Loader2 className="animate-spin" />} Check and save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
