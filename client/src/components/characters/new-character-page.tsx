import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  BriefcaseBusiness,
  ChevronDown,
  Crown,
  Flame,
  FolderOpen,
  Loader2,
  Plus,
  Sparkles,
  Upload,
  UserRound,
  UserRoundPen,
  Wand2,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useMediaModels } from "@/hooks/use-media-models";
import { api, mediaUrl, type CharacterBatch, type CharacterTake } from "@/lib/api";
import { cn } from "@/lib/utils";
import { CharacterForm, IMAGE_TYPES, MAX_IMAGE, type Draft } from "./characters-page";
import type { MediaAsset, ProjectSummary } from "@backend/lib/types";

/** Predefined character themes: clicking one has the agent write a new character of it (the archetypes live in the character service). */
const THEMES: { id: string; title: string; blurb: string; icon: LucideIcon; tint: string }[] = [
  {
    id: "eccentric",
    title: "The Eccentric",
    blurb: "Unforgettable quirky humans. Magnetic scene-stealers with offbeat charm.",
    icon: Wand2,
    tint: "from-orange-400/80 to-pink-500/80",
  },
  {
    id: "professional",
    title: "The Professional",
    blurb: "Clean cut, well spoken, competent",
    icon: BriefcaseBusiness,
    tint: "from-slate-300/80 to-slate-500/80",
  },
  {
    id: "wildcard",
    title: "The Wildcard",
    blurb: "Beyond human, anything can be a character, right?",
    icon: Bot,
    tint: "from-violet-400/80 to-amber-500/80",
  },
  {
    id: "familiar",
    title: "The Familiar",
    blurb: "Grounded and authentic, a relatable anchor for your story",
    icon: UserRound,
    tint: "from-emerald-400/70 to-stone-500/80",
  },
  {
    id: "wicked",
    title: "The Wicked",
    blurb: "Powerful antagonistic figures that command the screen",
    icon: Flame,
    tint: "from-zinc-500/80 to-red-600/80",
  },
  {
    id: "fantastical",
    title: "The Fantastical",
    blurb: "Ethereal, dreamlike beings fusing the human and the mythical",
    icon: Crown,
    tint: "from-sky-300/80 to-indigo-400/80",
  },
];

/** how the character is framed in the generated reference image (sent to the image agent with the prompt) */
const FORMATS = [
  { id: "portrait", label: "Portrait" },
  { id: "half-body", label: "Half body" },
  { id: "full-body", label: "Full body" },
  { id: "sheet", label: "Character sheet" },
] as const;
type FormatId = (typeof FORMATS)[number]["id"];

/** pictures the image agent makes per request (the user keeps one) */
const TAKES = 2;
/** the shape of the generated picture for each format (as the character service makes it) */
const TAKE_ASPECT: Record<FormatId, string> = { portrait: "aspect-[3/4]", "half-body": "aspect-[3/4]", "full-body": "aspect-[9/16]", sheet: "aspect-video" };
/** a description is at most this long; a prompt the agent wrote can be longer */
const MAX_DESCRIBE = 600;
const MAX_PROMPT = 2000;

/** An image generation in progress or done: its status, then the takes to pick from. */
interface Run {
  status: string;
  name?: string;
  batch?: CharacterBatch;
  format: FormatId;
}

/**
 * New character (/characters/new): build a reusable character in two steps.
 *   1. Click a template (its sample prompt) or describe one and press Enter: the character agent writes the image
 *      prompt, typed into the prompt box word by word. Nothing is generated yet.
 *   2. The user reads and edits it, then presses Enter: the image agent makes the takes from that exact prompt, and the
 *      user keeps one: it becomes the character.
 * Upload or Add from project create one from an existing picture right away.
 */
export function NewCharacterPage({ onBack }: { onBack: () => void }) {
  const models = useMediaModels().image;
  const [theme, setTheme] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [format, setFormat] = useState<FormatId>("portrait");
  const [model, setModel] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [fromProject, setFromProject] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [keeping, setKeeping] = useState<string | null>(null);
  /** step 1 running: the agent is typing the prompt into the box */
  const [writing, setWriting] = useState(false);
  /** step 1 done: the box holds the agent's prompt (maybe edited); Enter generates the image from it */
  const [written, setWritten] = useState<{ name: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** names the agent already gave per template on this page: the next click makes a different character */
  const madeRef = useRef<Record<string, string[]>>({});
  const fileRef = useRef<HTMLInputElement>(null);
  const generating = !!run && !run.batch;
  const busy = writing || generating;
  // leaving the page stops what is still running
  useEffect(() => () => abortRef.current?.abort(), []);
  // the design's default (Nano Banana 2.1) when the catalog has it, else the catalog's first image model
  const modelId = model ?? models.find((m) => m.id === "nano-banana-2.1")?.id ?? models[0]?.id ?? "";
  const modelName = models.find((m) => m.id === modelId)?.name ?? modelId;

  /** step 1: the character agent writes the image prompt, typed into the box word by word (no description: a new character of the template) */
  const writePrompt = async (description: string, themeId: string | null) => {
    if ((!description.trim() && !themeId) || busy) return;
    const before = prompt;
    const fromTemplate = !description.trim() && themeId ? themeId : null;
    const controller = new AbortController();
    abortRef.current = controller;
    setWriting(true);
    setWritten(null);
    setRun(null);
    setPrompt("");
    try {
      const res = await api.writeCharacterPrompt(
        { prompt: description.trim(), format, theme: themeId ?? undefined, model: modelId || undefined, avoid: fromTemplate ? madeRef.current[fromTemplate] : undefined },
        { onToken: (text) => setPrompt((p) => p + text) },
        controller.signal,
      );
      setPrompt(res.prompt);
      setWritten({ name: res.name });
      if (fromTemplate) madeRef.current[fromTemplate] = [...(madeRef.current[fromTemplate] ?? []), res.name].slice(-8);
    } catch (e) {
      // what was in the box comes back so nothing is lost
      setPrompt(description || before);
      if ((e as Error).name !== "AbortError") toast.error((e as Error).message);
    } finally {
      setWriting(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  /** step 2: the image agent makes the takes from the prompt in the box, as the user left it */
  const start = async () => {
    if (!prompt.trim() || busy || !written) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setRun({ status: "Starting…", format });
    try {
      const batch = await api.generateCharacter(
        { prompt: prompt.trim(), approved: true, name: written.name, format, theme: theme ?? undefined, model: modelId || undefined, count: TAKES },
        { onStatus: (text) => setRun((r) => r && { ...r, status: text }) },
        controller.signal,
      );
      setRun((r) => r && { ...r, batch, name: batch.name, status: "" });
      if (batch.failed) toast.info(`${batch.failed} take${batch.failed > 1 ? "s" : ""} couldn't be made.`);
    } catch (e) {
      setRun(null);
      if ((e as Error).name === "AbortError") return;
      toast.error((e as Error).message, { action: { label: "Create without image", onClick: () => openForm({}) } });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };
  const stop = () => {
    abortRef.current?.abort();
    setRun(null);
  };
  /** keep one take: it becomes the new character */
  const keep = async (take: CharacterTake) => {
    setKeeping(take.id);
    try {
      await api.pickCharacterTake(take.id);
      toast.success(`Created ${take.name}`);
      onBack();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setKeeping(null);
    }
  };

  /** a template: the agent writes a new character of it on every click (nothing is generated yet) */
  const pickTheme = (id: string) => {
    setTheme(id);
    void writePrompt("", id);
  };
  const openForm = (from: Partial<Draft>) =>
    setDraft({ character: null, title: "New character", hint: "A name, how they look, and a clear reference picture.", description: prompt.trim() || undefined, ...from });

  /** Enter: a description gets its prompt written first; a written (and maybe edited) prompt is generated */
  const generate = (e: React.FormEvent) => {
    e.preventDefault();
    if (written) void start();
    else void writePrompt(prompt, theme);
  };
  const upload = (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_IMAGE) return toast.error("That image is larger than 20 MB.");
    openForm({ file: f });
  };

  return (
    <div className="flex h-dvh flex-col overflow-y-auto bg-background">
      <header className="flex h-14 shrink-0 items-center gap-3 px-5 sm:px-6">
        <Button variant="ghost" size="icon" className="size-9" aria-label="Back to characters" onClick={onBack}>
          <ArrowLeft className="size-5" />
        </Button>
        <h1 className="text-base">New character</h1>
        <Button className="ml-auto rounded-xl bg-foreground px-4 text-background hover:bg-foreground/90" onClick={onBack}>
          Done
        </Button>
      </header>

      <main className="mx-auto flex w-full max-w-[880px] flex-1 flex-col px-4 pb-6">
        <p className="mt-2 mb-10 text-center text-2xl leading-snug text-muted-foreground sm:text-[34px]">
          Build and reuse characters for consistent videos.
          <br />
          Use a sample prompt below, or create from scratch.
        </p>

        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="Character themes">
          {THEMES.map((t) => {
            const on = theme === t.id;
            return (
              <li key={t.id}>
                <button
                  type="button"
                  aria-pressed={on}
                  disabled={busy}
                  onClick={() => pickTheme(t.id)}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-2xl bg-card p-3 text-left transition-colors hover:bg-accent/60 disabled:pointer-events-none disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    on && "bg-accent ring-2 ring-primary",
                  )}
                >
                  <span className={cn("relative flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-gradient-to-br", t.tint)} aria-hidden>
                    <t.icon className="size-9 text-white" strokeWidth={1.5} />
                    {/* the template's thumbnail (a portrait made from its sample prompt); the gradient and icon show if it can't load */}
                    <img
                      src={`/character-templates/${t.id}.webp`}
                      alt=""
                      width={96}
                      height={96}
                      loading="lazy"
                      decoding="async"
                      className="absolute inset-0 size-full object-cover"
                      onError={(e) => {
                        e.currentTarget.hidden = true;
                      }}
                    />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{t.title}</span>
                    <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{t.blurb}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>

        {/* prompt box */}
        <form onSubmit={generate} className="mx-auto mt-4 w-full max-w-[576px] rounded-2xl border border-border/80 bg-card p-3">
          <textarea
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value);
              // an emptied box starts over: the next Enter writes a new prompt
              if (!e.target.value.trim()) setWritten(null);
            }}
            readOnly={writing}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder={writing ? "Writing the prompt…" : "Describe your character..."}
            aria-label={written ? "The image prompt: edit it, then press Enter to generate the image" : "Describe your character"}
            maxLength={written || writing ? MAX_PROMPT : MAX_DESCRIBE}
            rows={written || writing ? 7 : 2}
            className="w-full resize-none bg-transparent px-1.5 text-sm outline-none placeholder:text-muted-foreground"
          />
          <div className="mt-2 flex items-center gap-2">
            <Button type="button" size="icon" variant="ghost" className="size-8 rounded-full bg-muted" aria-label="Add a reference picture" title="Add a reference picture" onClick={() => fileRef.current?.click()}>
              <Plus />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="sm" className="h-8 gap-1.5 rounded-full bg-muted/60 px-3 text-xs text-muted-foreground">
                  <UserRoundPen className="size-3.5" /> {format === "portrait" ? "Format" : FORMATS.find((f) => f.id === format)!.label}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-44">
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Format</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup value={format} onValueChange={(v) => setFormat(v as FormatId)}>
                  {FORMATS.map((f) => (
                    <DropdownMenuRadioItem key={f.id} value={f.id}>
                      {f.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="sm" className="ml-auto h-8 gap-1.5 rounded-full bg-muted/60 px-3 text-xs">
                  <Sparkles className="size-3.5" /> {modelName} <ChevronDown className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Image model</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup value={modelId} onValueChange={setModel}>
                  {models.map((m) => (
                    <DropdownMenuRadioItem key={m.id} value={m.id}>
                      {m.name}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              type="submit"
              size="icon"
              variant="ghost"
              className="size-8 rounded-full bg-muted"
              aria-label={written ? "Generate the image" : "Write the prompt"}
              title={written ? "Generate the image" : "Write the prompt"}
              disabled={!prompt.trim() || busy}
            >
              <ArrowRight />
            </Button>
          </div>
          {(writing || written) && (
            <p className="mt-2 flex items-center gap-2 px-1.5 text-xs text-muted-foreground" aria-live="polite">
              {writing ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" /> The agent is writing the prompt…
                  <Button type="button" variant="ghost" size="sm" className="ml-auto h-6 rounded-full px-2.5 text-xs" onClick={stop}>
                    Stop
                  </Button>
                </>
              ) : (
                <>
                  <Sparkles className="size-3.5 text-primary" /> Prompt written by the agent: read it, edit it if you like, then press Enter to generate the image.
                </>
              )}
            </p>
          )}
        </form>

        {run && (
          <section aria-label="Generated character" aria-live="polite" className="mx-auto mt-4 w-full max-w-[576px] rounded-2xl border border-border/80 bg-card p-4">
            <div className="flex items-center gap-2 text-sm">
              {generating ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : <Sparkles className="size-4 text-primary" />}
              <span className="min-w-0 flex-1 truncate">{generating ? run.status : `${run.name ?? "Your character"}: pick the take to keep`}</span>
              {generating ? (
                <Button type="button" variant="ghost" size="sm" className="h-7 rounded-full px-3 text-xs" onClick={stop}>
                  Stop
                </Button>
              ) : (
                <Button type="button" variant="ghost" size="sm" className="h-7 rounded-full px-3 text-xs" onClick={() => void start()} disabled={!prompt.trim() || !written}>
                  Generate again
                </Button>
              )}
            </div>
            {run.batch && (
              <ul className="mt-3 grid grid-cols-2 gap-3">
                {run.batch.takes.map((take, i) => (
                  <li key={take.id} className="flex flex-col gap-2">
                    <img src={take.image} alt={`Take ${i + 1} of ${take.name}`} className={cn("w-full rounded-xl bg-muted object-cover", TAKE_ASPECT[run.format])} />
                    <Button type="button" size="sm" className="rounded-xl" onClick={() => void keep(take)} disabled={!!keeping}>
                      {keeping === take.id ? <Loader2 className="animate-spin" /> : null} Use this
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <div className="mx-auto mt-4 grid w-full max-w-[576px] grid-cols-2 gap-2">
          <Button variant="secondary" className="h-10 rounded-xl" onClick={() => fileRef.current?.click()}>
            <Upload /> Upload
          </Button>
          <Button variant="secondary" className="h-10 rounded-xl" onClick={() => setFromProject(true)}>
            <Plus /> Add from project
          </Button>
        </div>
        <input ref={fileRef} type="file" accept={IMAGE_TYPES} className="hidden" onChange={(e) => (upload(e.target.files?.[0]), (e.target.value = ""))} />
      </main>

      <Dialog open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogTitle className="sr-only">{draft?.title}</DialogTitle>
          <DialogDescription className="sr-only">{draft?.hint}</DialogDescription>
          {draft && (
            <CharacterForm
              key={`${draft.description ?? ""}:${draft.file?.name ?? ""}`}
              draft={draft}
              onCancel={() => setDraft(null)}
              onSaved={(c) => {
                setDraft(null);
                toast.success(`Created ${c.name}`);
                onBack();
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      <ProjectImagePicker
        open={fromProject}
        onClose={() => setFromProject(false)}
        onPick={(file) => {
          setFromProject(false);
          openForm({ file });
        }}
      />
    </div>
  );
}

/** Add from project: pick one of your videos, then one of its images, as the character's reference picture. */
function ProjectImagePicker({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (file: File) => void }) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [images, setImages] = useState<MediaAsset[] | null>(null);
  const [loadingRef, setLoadingRef] = useState<string | null>(null);

  useEffect(() => {
    if (!open || projects) return;
    api
      .projects()
      .then((r) => setProjects(r.data))
      .catch((e) => {
        setProjects([]);
        toast.error((e as Error).message);
      });
  }, [open, projects]);

  const openProject = async (p: ProjectSummary) => {
    setProject(p);
    setImages(null);
    try {
      setImages((await api.project(p.id)).media.filter((m) => m.kind === "image"));
    } catch (e) {
      setImages([]);
      toast.error((e as Error).message);
    }
  };
  const pick = async (m: MediaAsset) => {
    if (!project) return;
    setLoadingRef(m.ref);
    try {
      const res = await fetch(mediaUrl(project.id, m.ref));
      if (!res.ok) throw new Error("Couldn't load that image.");
      const blob = await res.blob();
      const ext = m.mime.split("/")[1]?.replace("jpeg", "jpg") ?? "png";
      onPick(new File([blob], /\.\w+$/.test(m.name) ? m.name : `${m.name || "image"}.${ext}`, { type: m.mime }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLoadingRef(null);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) return;
        setProject(null);
        setImages(null);
        onClose();
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{project ? project.title : "Add from project"}</DialogTitle>
          <DialogDescription>{project ? "Pick an image to use as the character's reference picture." : "Pick one of your videos to choose an image from."}</DialogDescription>
        </DialogHeader>
        {!project ? (
          !projects ? (
            <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Loading…
            </p>
          ) : !projects.length ? (
            <p className="py-10 text-center text-sm text-muted-foreground">You have no videos yet.</p>
          ) : (
            <ul className="flex max-h-80 flex-col divide-y overflow-y-auto rounded-xl border">
              {projects.map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => void openProject(p)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-accent/60">
                    <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{p.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : !images ? (
          <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </p>
        ) : (
          <>
            {!images.length ? (
              <p className="py-10 text-center text-sm text-muted-foreground">This video has no images.</p>
            ) : (
              <ul className="grid max-h-80 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
                {images.map((m) => (
                  <li key={m.ref}>
                    <button
                      type="button"
                      onClick={() => void pick(m)}
                      disabled={!!loadingRef}
                      className="relative block aspect-square w-full overflow-hidden rounded-lg border bg-muted hover:ring-2 hover:ring-primary"
                      title={m.name}
                    >
                      <img src={mediaUrl(project.id, m.ref)} alt={m.name} loading="lazy" className="size-full object-cover" />
                      {loadingRef === m.ref && (
                        <span className="absolute inset-0 flex items-center justify-center bg-background/70">
                          <Loader2 className="size-5 animate-spin" />
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <Button variant="ghost" size="sm" className="self-start" onClick={() => setProject(null)}>
              <ArrowLeft /> All videos
            </Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
