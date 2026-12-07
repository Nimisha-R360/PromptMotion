import { useEffect, useState } from "react";
import { Film, Loader2, RotateCcw, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { BinItem } from "@backend/lib/types";

const DAY = 86_400_000;

function deletedAgo(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** whole days left before the video is removed for good (0 = today) */
const daysLeft = (purgeAt: string) => Math.max(0, Math.ceil((new Date(purgeAt).getTime() - Date.now()) / DAY));

/**
 * The Bin (/trash): videos the user deleted, kept for 30 days. Each can be restored (back to Videos, as it was) or
 * deleted for good; after 30 days the server removes it for good on its own.
 */
export function BinPage({ onOpenProject }: { onOpenProject: (id: string) => void }) {
  const [items, setItems] = useState<BinItem[] | null>(null);
  const [days, setDays] = useState(30);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  /** waiting for confirmation: one video, or every video in the Bin */
  const [confirm, setConfirm] = useState<BinItem | "all" | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .bin()
      .then((r) => {
        if (!alive) return;
        setItems(r.data);
        setDays(r.days);
      })
      .catch(() => alive && setError(true));
    return () => {
      alive = false;
    };
  }, []);

  const q = query.trim().toLowerCase();
  const shown = (items ?? []).filter((p) => !q || p.title.toLowerCase().includes(q));
  const drop = (ids: string[]) => setItems((list) => (list ?? []).filter((p) => !ids.includes(p.id)));

  const restore = async (p: BinItem) => {
    setBusyId(p.id);
    try {
      await api.restoreFromBin(p.id);
      drop([p.id]);
      toast.success(`Restored “${p.title}”`, { action: { label: "Open", onClick: () => onOpenProject(p.id) } });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const deleteForever = async () => {
    const target = confirm;
    setConfirm(null);
    if (!target || !items) return;
    const list = target === "all" ? items : [target];
    setBusyId(target === "all" ? "all" : target.id);
    const gone: string[] = [];
    let failed = 0;
    for (const p of list) {
      try {
        await api.deleteForever(p.id);
        gone.push(p.id);
      } catch {
        failed++;
      }
    }
    drop(gone);
    setBusyId(null);
    if (failed) toast.error(`Couldn't delete ${failed} ${failed === 1 ? "video" : "videos"}. Try again in a moment.`);
    else if (target === "all") toast.success(`Emptied the Bin (${gone.length} ${gone.length === 1 ? "video" : "videos"})`);
    else toast.success(`Deleted “${target.title}” for good`);
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-8 sm:px-8 sm:py-10 [&_svg]:[stroke-width:1.5]">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-medium">Bin</h1>
          <p className="mt-1 text-sm text-muted-foreground">Deleted videos stay here for {days} days, then they are deleted for good.</p>
        </div>
        {!!items?.length && (
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <div className="relative flex-1 sm:w-64 sm:flex-none">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input aria-label="Search the Bin" placeholder="Search the Bin" value={query} onChange={(e) => setQuery(e.target.value)} className="h-9 pl-8" />
              {query && (
                <button aria-label="Clear search" onClick={() => setQuery("")} className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                  <X className="size-4" />
                </button>
              )}
            </div>
            <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => setConfirm("all")} disabled={!!busyId}>
              {busyId === "all" ? <Loader2 className="animate-spin" /> : <Trash2 />} Empty Bin
            </Button>
          </div>
        )}
      </header>

      {error ? (
        <p className="py-16 text-center text-sm text-muted-foreground">Couldn&apos;t load the Bin. Try again in a moment.</p>
      ) : !items ? (
        <p className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Loading…
        </p>
      ) : !items.length ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-16 text-center">
          <Trash2 className="size-6 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">The Bin is empty. Videos you delete stay here for {days} days.</p>
        </div>
      ) : !shown.length ? (
        <p className="py-16 text-center text-sm text-muted-foreground">No videos in the Bin match “{query}”.</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {shown.map((p) => {
            const left = daysLeft(p.purgeAt);
            const busy = busyId === p.id || busyId === "all";
            return (
              <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
                  <Film className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{p.title}</span>
                  <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                    {p.slideCount} {p.slideCount === 1 ? "slide" : "slides"}
                    <span aria-hidden>·</span>
                    deleted {deletedAgo(p.deletedAt)}
                    <span aria-hidden>·</span>
                    <span className={cn(left <= 3 && "text-destructive")} title={`Deleted for good on ${new Date(p.purgeAt).toLocaleString()}`}>
                      {left === 0 ? "deleted for good today" : `deleted for good in ${left} ${left === 1 ? "day" : "days"}`}
                    </span>
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <Button size="sm" variant="outline" onClick={() => restore(p)} disabled={busy}>
                    {busyId === p.id ? <Loader2 className="animate-spin" /> : <RotateCcw />} Restore
                  </Button>
                  <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setConfirm(p)} disabled={busy} aria-label={`Delete “${p.title}” for good`} title="Delete for good">
                    <Trash2 />
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === "all" ? "Empty the Bin?" : `Delete “${confirm?.title}” for good?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "all" ? `All ${items?.length ?? 0} videos in the Bin` : "The video"}, with slides, chat history and uploaded media, will be deleted for good. You can&apos;t undo this.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={deleteForever}>
              {confirm === "all" ? "Empty Bin" : "Delete for good"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
