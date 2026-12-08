import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ImagePlus, Loader2, PanelRight, Pencil, Plus, Settings2, Sparkles, Trash2, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { api, type Character } from "@/lib/api";
import type { Session } from "@/lib/auth";
import { cn } from "@/lib/utils";

/** same limit as the server */
export const MAX_IMAGE = 20 * 1024 * 1024;
export const IMAGE_TYPES = ".png,.jpg,.jpeg,.webp";
/** the image agent isn't integrated yet: these prompt-bar controls are shown but off */
const AGENT_SOON = "Available when the image agent is added";

const TILE = "relative flex aspect-square w-full flex-col overflow-hidden rounded-2xl border border-foreground/30 bg-card/40 transition-colors";

/** what the character form opens with */
export interface Draft {
  /** the character being edited; null = a new one */
  character: Character | null;
  title: string;
  hint: string;
  name?: string;
  description?: string;
  file?: File;
}

/**
 * Characters (/characters): the user's reusable characters, like Google Flow's. Tiles for New character and Create my
 * avatar, then one tile per character (click to edit), and a prompt bar at the bottom: describe a character (or attach
 * a picture with +) to start one from it. The image agent will later generate and use characters from that bar; until
 * then its agent controls are shown but turned off.
 */
export function CharactersPage({ session, onNewCharacter }: { session: Session; /** the New character tile: opens the New character page */ onNewCharacter: () => void }) {
  const [characters, setCharacters] = useState<Character[] | null>(null);
  const [error, setError] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  /** open the character form in a side panel instead of a dialog (the prompt bar's "Use side panel") */
  const [sidePanel, setSidePanel] = useState(false);
  const [confirm, setConfirm] = useState<Character | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [goal, setGoal] = useState("");
  const attachRef = useRef<HTMLInputElement>(null);
  const firstName = session.name.trim().split(/\s+/)[0] || "there";

  useEffect(() => {
    let alive = true;
    api
      .characters()
      .then((list) => alive && setCharacters(list))
      .catch(() => alive && setError(true));
    return () => {
      alive = false;
    };
  }, []);

  const newCharacter = (from: Partial<Draft> = {}) =>
    setDraft({ character: null, title: "New character", hint: "A name, how they look, and a clear reference picture.", ...from });
  const myAvatar = () =>
    setDraft({ character: null, title: "Create my avatar", hint: "Upload a clear photo of yourself, facing the camera, and describe your look.", name: session.name });
  const edit = (c: Character) => setDraft({ character: c, title: `Edit ${c.name}`, hint: "A name, how they look, and a clear reference picture." });

  /** the prompt bar: until the image agent exists, a described goal starts a new character from it */
  const submitGoal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!goal.trim()) return;
    newCharacter({ description: goal.trim() });
    setGoal("");
  };
  const attach = (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_IMAGE) return toast.error("That image is larger than 20 MB.");
    newCharacter({ file: f, description: goal.trim() || undefined });
    setGoal("");
  };

  const remove = async () => {
    const c = confirm;
    setConfirm(null);
    if (!c) return;
    setBusyId(c.id);
    try {
      await api.deleteCharacter(c.id);
      setCharacters((list) => (list ?? []).filter((x) => x.id !== c.id));
      toast.success(`Deleted ${c.name}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const form = draft && (
    <CharacterForm
      key={draft.character?.id ?? `${draft.title}:${draft.description ?? ""}:${draft.file?.name ?? ""}`}
      draft={draft}
      onCancel={() => setDraft(null)}
      onSaved={(c, created) => {
        setCharacters((list) => (created ? [...(list ?? []), c] : (list ?? []).map((x) => (x.id === c.id ? c : x))));
        setDraft(null);
        toast.success(created ? `Created ${c.name}` : `Saved ${c.name}`);
      }}
    />
  );

  return (
    <div className="flex min-h-full flex-col">
      <div className="flex-1 p-2.5 sm:p-3">
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-4 sm:grid-cols-[repeat(auto-fill,248px)]" aria-label="Characters">
          <li>
            <button type="button" onClick={onNewCharacter} className={cn(TILE, "items-center justify-center hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none")}>
              <Plus className="size-9 text-foreground/80" strokeWidth={1.5} />
              <span className="absolute inset-x-0 bottom-5 text-center text-sm">New character</span>
            </button>
          </li>
          <li>
            <button type="button" onClick={myAvatar} className={cn(TILE, "items-center justify-center hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none")}>
              <UserRound className="size-9 fill-foreground/70 text-foreground/70" strokeWidth={1.5} />
              <span className="absolute inset-x-0 bottom-5 text-center text-sm">Create my avatar</span>
            </button>
          </li>
          {characters?.map((c) => (
            <li key={c.id} className="group relative">
              <button
                type="button"
                onClick={() => edit(c)}
                disabled={busyId === c.id}
                className={cn(TILE, "hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none")}
                title={c.description || c.name}
                aria-label={`Edit ${c.name}`}
              >
                {c.image ? (
                  <img src={c.image} alt="" loading="lazy" className="absolute inset-0 size-full object-cover" />
                ) : (
                  <UserRound className="absolute inset-0 m-auto size-9 text-muted-foreground" strokeWidth={1.5} />
                )}
                <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-3 pt-8 pb-4 text-center text-sm text-white">
                  <span className="block truncate">{c.name}</span>
                </span>
                {busyId === c.id && (
                  <span className="absolute inset-0 flex items-center justify-center bg-background/70">
                    <Loader2 className="size-5 animate-spin" aria-label="Working" />
                  </span>
                )}
              </button>
              <span className="absolute top-2 right-2 flex gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                <Button size="icon" variant="secondary" className="size-8 rounded-full" aria-label={`Edit ${c.name}`} title="Edit" onClick={() => edit(c)} disabled={busyId === c.id}>
                  <Pencil />
                </Button>
                <Button size="icon" variant="secondary" className="size-8 rounded-full text-destructive hover:text-destructive" aria-label={`Delete ${c.name}`} title="Delete" onClick={() => setConfirm(c)} disabled={busyId === c.id}>
                  <Trash2 />
                </Button>
              </span>
            </li>
          ))}
        </ul>
        {error ? (
          <p className="py-10 text-center text-sm text-muted-foreground">Couldn&apos;t load your characters. Try again in a moment.</p>
        ) : !characters ? (
          <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </p>
        ) : null}
      </div>

      {/* prompt bar */}
      <div className="sticky bottom-0 flex justify-center px-3 pt-6 pb-6">
        <div className="w-full max-w-[660px] overflow-hidden rounded-[22px] border border-border/80 bg-card shadow-lg">
          <div className="flex items-center gap-3 border-b border-border/60 px-4 py-3">
            <Sparkles className="size-5 shrink-0 fill-foreground" strokeWidth={1.5} aria-hidden />
            <p className="min-w-0 flex-1 truncate text-[17px]">Hey {firstName}, start with an idea, a prompt or a question.</p>
            <button
              type="button"
              aria-pressed={sidePanel}
              onClick={() => setSidePanel((v) => !v)}
              className={cn(
                "flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors hover:bg-accent",
                sidePanel ? "bg-accent text-foreground" : "bg-muted text-muted-foreground",
              )}
              title="Open the character form in a side panel instead of a dialog"
            >
              <PanelRight className="size-4" /> Use side panel
            </button>
          </div>
          <form onSubmit={submitGoal} className="flex items-center gap-2 px-2.5 py-2.5">
            <Button type="button" size="icon" variant="ghost" className="size-8 shrink-0 rounded-full bg-muted" aria-label="Attach a picture" title="Attach a picture" onClick={() => attachRef.current?.click()}>
              <Plus />
            </Button>
            <input ref={attachRef} type="file" accept={IMAGE_TYPES} className="hidden" onChange={(e) => (attach(e.target.files?.[0]), (e.target.value = ""))} />
            <input
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="Describe your goal"
              aria-label="Describe your goal"
              maxLength={600}
              className="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
            <Button type="button" size="icon" variant="ghost" className="size-8 shrink-0" aria-label="Settings" title={AGENT_SOON} disabled>
              <Settings2 />
            </Button>
            <button type="button" role="switch" aria-checked="false" aria-label="Image agent" title={AGENT_SOON} disabled className="flex h-8 w-12 shrink-0 items-center rounded-full bg-muted px-0.5 opacity-60">
              <span className="ml-auto flex size-7 items-center justify-center rounded-full bg-foreground text-background">
                <Sparkles className="size-3.5 fill-current" />
              </span>
            </button>
            <Button type="submit" size="icon" variant="ghost" className="size-8 shrink-0 rounded-full bg-muted" aria-label="Start" title="Start a new character from this" disabled={!goal.trim()}>
              <ArrowRight />
            </Button>
          </form>
        </div>
      </div>

      {sidePanel ? (
        <Sheet open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
          <SheetContent side="right" className="w-full overflow-y-auto p-5 sm:max-w-md">
            <SheetTitle className="sr-only">{draft?.title}</SheetTitle>
            <SheetDescription className="sr-only">{draft?.hint}</SheetDescription>
            {form}
          </SheetContent>
        </Sheet>
      ) : (
        <Dialog open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
          <DialogContent className="sm:max-w-lg">
            <DialogTitle className="sr-only">{draft?.title}</DialogTitle>
            <DialogDescription className="sr-only">{draft?.hint}</DialogDescription>
            {form}
          </DialogContent>
        </Dialog>
      )}

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {confirm?.name}?</AlertDialogTitle>
            <AlertDialogDescription>The character and their reference image will be deleted. You can&apos;t undo this.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** New / edit character: name, look and reference image. */
export function CharacterForm({ draft, onCancel, onSaved }: { draft: Draft; onCancel: () => void; onSaved: (c: Character, created: boolean) => void }) {
  const character = draft.character;
  const [name, setName] = useState(character?.name ?? draft.name ?? "");
  const [description, setDescription] = useState(character?.description ?? draft.description ?? "");
  /** a new image to upload; null = remove the current one; undefined = keep it */
  const [file, setFile] = useState<File | null | undefined>(draft.file);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);
  const shown = file ? preview : file === null ? null : (character?.image ?? null);

  const pick = (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_IMAGE) return toast.error("That image is larger than 20 MB.");
    setFile(f);
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return toast.error("Give the character a name.");
    setSaving(true);
    try {
      const saved = character
        ? await api.updateCharacter(character.id, { name, description, ...(file !== undefined ? { image: file } : {}) })
        : await api.createCharacter({ name, description, image: file ?? undefined });
      onSaved(saved, !character);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold">{draft.title}</h2>
        <p className="text-sm text-muted-foreground">{draft.hint}</p>
      </div>
      <div className="flex items-start gap-4">
        <div className="flex shrink-0 flex-col items-center gap-1.5">
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="relative flex aspect-square w-28 items-center justify-center overflow-hidden rounded-xl border border-dashed bg-muted text-muted-foreground hover:text-foreground"
            title="Upload a reference image"
            aria-label="Upload a reference image"
          >
            {shown ? <img src={shown} alt="" className="size-full object-cover" /> : <ImagePlus className="size-6" />}
          </button>
          {shown && (
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setFile(file ? undefined : null)}>
              <X /> Remove
            </Button>
          )}
          <input ref={fileRef} type="file" accept={IMAGE_TYPES} className="hidden" onChange={(e) => (pick(e.target.files?.[0]), (e.target.value = ""))} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (e.g. Maya)" maxLength={60} aria-label="Name" autoFocus />
          <Textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="How they look: age, face, hair, build, clothing, style (e.g. a woman in her 30s with short curly red hair, round glasses, a mustard raincoat)"
            maxLength={600}
            rows={6}
            aria-label="How the character looks"
          />
        </div>
      </div>
      <p className="text-xs leading-snug text-muted-foreground">PNG, JPG or WebP, up to 20 MB. Only use pictures of people who agreed to it.</p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving}>
          {saving && <Loader2 className="animate-spin" />}
          {character ? "Save" : "Create"}
        </Button>
      </div>
    </form>
  );
}
