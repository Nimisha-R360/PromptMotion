import { useEffect, useState } from "react";
import { formatDistanceToNowStrict } from "date-fns";
import { toast } from "sonner";
import { CircleAlert, CircleCheck, Download, ExternalLink, Loader2, MessageSquareText, MoreHorizontal, PenLine, RotateCw, Search, Trash2, WandSparkles, X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { filmsApi, type KieStatus } from "@/lib/films-api";
import { AiCover, aiMeta, useAiList } from "@/components/films/ai-list";
import { KieBudget } from "@/components/films/budget";
import { creditsLabel, styleOf, type FilmKind, type FilmSummary } from "@backend/lib/film/types";
import { cn } from "@/lib/utils";

const WORDS: Record<FilmKind, { title: string; one: string; empty: string; gone: string }> = {
  image: {
    title: "The team’s pictures",
    one: "picture set",
    empty: "No pictures yet. Describe one above: a picture costs about 4 credits ($0.02).",
    gone: "This removes the pictures and the photos added to them. Credits already spent aren’t returned.",
  },
  film: {
    title: "The team’s AI videos",
    one: "AI video",
    empty: "No AI videos yet. Describe one above: a 15-second video costs about 80 credits ($0.40).",
    gone: "This removes the video with its pictures, clips and voice-over. Credits already spent aren’t returned.",
  },
};
const SHOW = 12;

// Sections fade in with the page's entrance (data-enter, from opacity 0): the page using them calls useEntrance.

/** Home when Image or Video is picked: the team's pictures or AI videos, the kie.ai balance, and how it works. */
export function AiWork({ kind, onOpen }: { kind: FilmKind; onOpen: (id: string) => void }) {
  return (
    <div className="grid gap-6 lg:grid-cols-[1.5fr_1fr]">
      <AiList key={kind} kind={kind} onOpen={onOpen} />
      <AiSide kind={kind} />
    </div>
  );
}

/** the kie.ai balance and the three steps (beside Home's list, beside the Studio's box) */
export function AiSide({ kind }: { kind: FilmKind }) {
  const [kie, setKie] = useState<KieStatus | null>(null);
  useEffect(() => {
    filmsApi.kie().then(setKie, () => {});
  }, []);
  return (
    <div className="flex flex-col gap-6">
      <section data-enter aria-label="kie.ai balance" className="flex flex-col gap-2 opacity-0">
        <KieBudget status={kie} onChange={setKie} />
        <p className="px-1 text-xs text-muted-foreground">Pictures and AI videos are paid from the team’s kie.ai balance. Slides don’t use it.</p>
      </section>
      <AiHowItWorks kind={kind} />
    </div>
  );
}

/** the team's pictures or AI videos as cards: open, rename, delete. wide: the whole page width (more cards a row) */
export function AiList({ kind, onOpen, wide = false }: { kind: FilmKind; onOpen: (id: string) => void; wide?: boolean }) {
  const { items, error, retry, edit } = useAiList(kind);
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<FilmSummary | null>(null);
  const [toDelete, setToDelete] = useState<FilmSummary | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const words = WORDS[kind];
  const q = query.trim().toLowerCase();
  const shown = (items ?? []).filter((f) => !q || f.title.toLowerCase().includes(q));
  const made = (items ?? []).reduce((n, f) => n + f.clips, 0);
  const spent = (items ?? []).reduce((n, f) => n + f.credits, 0);

  const rename = async (f: FilmSummary, title: string) => {
    setRenaming(null);
    const t = title.trim();
    if (!t || t === f.title) return;
    setBusyId(f.id);
    try {
      await filmsApi.update(f.id, { title: t });
      edit((list) => list.map((x) => (x.id === f.id ? { ...x, title: t } : x)));
      toast.success("Renamed");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };
  const remove = async () => {
    const f = toDelete;
    setToDelete(null);
    if (!f) return;
    setBusyId(f.id);
    try {
      await filmsApi.remove(f.id);
      edit((list) => list.filter((x) => x.id !== f.id));
      toast.success(`Deleted “${f.title}”`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section data-enter aria-label={words.title} className="flex flex-col self-start rounded-xl border bg-card opacity-0">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-5 py-3">
        <h2 className="text-[15px] font-medium">{words.title}</h2>
        {!!items?.length && (
          <span className="text-xs text-muted-foreground">
            {kind === "image" ? `${made} ${made === 1 ? "picture" : "pictures"} made` : `${made} ${made === 1 ? "clip" : "clips"} made`} · {creditsLabel(spent)} spent
          </span>
        )}
        {!!items?.length && (
          <div className="relative ml-auto w-full sm:w-44">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label={`Search ${words.title.toLowerCase()}`} placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} className="h-8 pl-8 text-[13px]" />
            {query && (
              <button aria-label="Clear search" onClick={() => setQuery("")} className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                <X className="size-4" />
              </button>
            )}
          </div>
        )}
      </header>

      <div className="p-3">
        {error ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 p-3">
            <CircleAlert className="size-4 text-destructive" />
            <p className="min-w-0 flex-1 text-sm">
              Couldn’t load them. <span className="text-muted-foreground">{error}</span>
            </p>
            <Button variant="outline" size="sm" onClick={retry}>
              <RotateCw /> Try again
            </Button>
          </div>
        ) : !items ? (
          <div className={cn("grid gap-3 sm:grid-cols-2", wide ? "lg:grid-cols-3 xl:grid-cols-4" : "xl:grid-cols-3")}>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-52 rounded-lg" />
            ))}
          </div>
        ) : !items.length ? (
          <p className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-10 text-center text-[13px] text-muted-foreground">
            <WandSparkles className="size-6" />
            {words.empty}
          </p>
        ) : !shown.length ? (
          <p className="px-3 py-8 text-center text-[13px] text-muted-foreground">Nothing matches “{query}”</p>
        ) : (
          <ul className={cn("grid gap-3 sm:grid-cols-2", wide ? "lg:grid-cols-3 xl:grid-cols-4" : "xl:grid-cols-3")}>
            {shown.slice(0, SHOW).map((f) => (
              <li key={f.id} className="group relative overflow-hidden rounded-lg border bg-background transition-colors duration-150 hover:border-primary/50">
                <button onClick={() => onOpen(f.id)} className="block w-full text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                  <AiCover film={f} fit={kind === "image" ? "contain" : "cover"} className="aspect-[4/3] w-full" />
                  <span className="flex flex-col gap-0.5 p-3">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{f.title}</span>
                      {busyId === f.id && <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />}
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {aiMeta(f)} · {f.aspect} · {styleOf(f.style).label}
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {creditsLabel(f.credits)} · {formatDistanceToNowStrict(new Date(f.updatedAt), { addSuffix: true })}
                    </span>
                  </span>
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="secondary"
                      size="icon"
                      className="absolute top-2 right-2 size-8 opacity-0 shadow-sm group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                      aria-label={`More for ${f.title}`}
                    >
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-44">
                    <DropdownMenuItem onSelect={() => onOpen(f.id)}>
                      <ExternalLink /> Open
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setRenaming(f)}>
                      <PenLine /> Rename
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => setToDelete(f)}>
                      <Trash2 /> Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            ))}
          </ul>
        )}
        {shown.length > SHOW && <p className="px-1 pt-3 text-xs text-muted-foreground">{shown.length - SHOW} more · search to find them</p>}
      </div>

      <RenameDialog film={renaming} onClose={() => setRenaming(null)} onSave={rename} />
      <AlertDialog open={!!toDelete} onOpenChange={(o) => !o && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{toDelete?.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {words.gone} The whole team shares this {words.one}. You can’t undo this.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function RenameDialog({ film, onClose, onSave }: { film: FilmSummary | null; onClose: () => void; onSave: (f: FilmSummary, title: string) => void }) {
  return (
    <Dialog open={!!film} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Rename</DialogTitle>
        </DialogHeader>
        {film && (
          <form
            id="rename-ai"
            onSubmit={(e) => {
              e.preventDefault();
              onSave(film, new FormData(e.currentTarget).get("title") as string);
            }}
          >
            <Input name="title" defaultValue={film.title} autoFocus onFocus={(e) => e.currentTarget.select()} maxLength={120} aria-label="New title" />
          </form>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="rename-ai">
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const HOW: Record<FilmKind, { title: string; steps: { icon: LucideIcon; title: string; body: string }[] }> = {
  image: {
    title: "A picture in three steps",
    steps: [
      { icon: MessageSquareText, title: "Describe it", body: "What’s in it and where it will be posted. Put any words it should show in quotes." },
      { icon: PenLine, title: "Check what the AI wrote", body: "Change anything in plain words. Add a photo of your product so it looks like the real thing." },
      { icon: Download, title: "Approve and download", body: "About 4 credits ($0.02) a picture. Redo one picture without paying for the others." },
    ],
  },
  film: {
    title: "An AI video in three steps",
    steps: [
      { icon: MessageSquareText, title: "Describe it", body: "Who’s in it, what happens, how long, and where it will be posted." },
      { icon: PenLine, title: "Approve each step", body: "The AI writes the characters, places and shots. Then come their pictures, the storyboard and the videos." },
      { icon: CircleCheck, title: "Download the MP4", body: "Each button shows its cost first. A 15-second video costs about 80 credits ($0.40)." },
    ],
  },
};

function AiHowItWorks({ kind }: { kind: FilmKind }) {
  const how = HOW[kind];
  return (
    <section data-enter aria-label="How it works" className="self-start rounded-xl border bg-card p-5 opacity-0">
      <h2 className="text-[15px] font-medium">{how.title}</h2>
      <ol className="mt-4 flex flex-col gap-4">
        {how.steps.map((s, i) => (
          <li key={s.title} className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background">
              <s.icon className="size-4 text-muted-foreground" />
            </span>
            <span>
              <span className="block text-sm font-medium">
                {i + 1}. {s.title}
              </span>
              <span className="mt-0.5 block text-[13px] leading-5 text-muted-foreground">{s.body}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-5 text-[13px] text-muted-foreground">Nothing is spent until you approve a step.</p>
    </section>
  );
}
