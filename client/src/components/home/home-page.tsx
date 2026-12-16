import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatDistanceToNowStrict } from "date-fns";
import { animate } from "animejs";
import { toast } from "sonner";
import {
  ArrowRight,
  ChartColumn,
  CircleAlert,
  CircleCheck,
  Dices,
  ExternalLink,
  GraduationCap,
  LayoutGrid,
  History,
  Lightbulb,
  ListChecks,
  Loader2,
  MessageSquareText,
  MoreHorizontal,
  PenLine,
  Rocket,
  RotateCw,
  Search,
  Shuffle,
  Smartphone,
  Trash2,
  Upload,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { api, type Registry } from "@/lib/api";
import { claimProjects, type Session } from "@/lib/auth";
import type { ProjectSummary } from "@backend/lib/types";
import { TEMPLATES, type StartOptions, type TemplateId } from "@backend/lib/start-options";
import type { ComponentMeta } from "@backend/runtime/registry";
import { cn } from "@/lib/utils";
import { reducedMotion, useEntrance } from "@/components/auth/motion";
import { EXAMPLES } from "@/components/films/film-chat";
import { KindSwitch, filmKindOf, type MakeKind } from "@/components/shell/make-kind";
import type { AiChoices } from "@/lib/films-api";
import type { FilmKind } from "@backend/lib/film/types";
import { AiOptions, NO_PICKS, aiChoices, aiCost, type AiPicks } from "@/components/films/ai-options";
import { ImprovePrompt } from "@/components/films/improve-prompt";
import { AiWork } from "./ai-work";

export type HomeDestination = "library" | "studio";
export interface StartRequest {
  prompt: string;
  options?: StartOptions;
  files?: File[];
}

/** a video's stage: a quiet label with a status dot (the only colour in a row) */
const STAGE: Record<ProjectSummary["stage"], { label: string; dot: string }> = {
  outline: { label: "Planning", dot: "bg-amber-500" },
  outline_review: { label: "Outline ready", dot: "bg-amber-500" },
  designing: { label: "Designing", dot: "bg-primary" },
  complete: { label: "Completed", dot: "bg-emerald-500" },
};

function StageLabel({ stage }: { stage: ProjectSummary["stage"] }) {
  return (
    <span className="flex items-center gap-1.5">
      <span aria-hidden className={cn("size-1.5 rounded-full", STAGE[stage].dot)} />
      {STAGE[stage].label}
    </span>
  );
}

/**
 * Signature: a video's progress as a filmstrip — one frame per slide, filled once the slide is approved, with a
 * mono count. Long videos keep at most 12 frames (each then stands for a few slides).
 */
function Filmstrip({ done, total, size = "sm" }: { done: number; total: number; size?: "sm" | "lg" }) {
  const frames = Math.max(1, Math.min(total, 12));
  const filled = total ? Math.round((done / total) * frames) : 0;
  const lg = size === "lg";
  return (
    <span role="img" aria-label={`${done} of ${total} slides approved`} className={cn("flex items-center gap-3", lg && "w-full")}>
      <span aria-hidden className={cn("flex", lg ? "flex-1 gap-1" : "gap-0.5")}>
        {Array.from({ length: frames }, (_, i) => (
          <span
            key={i}
            className={cn(
              lg ? "h-6 flex-1 rounded-[3px]" : "h-3 w-2 rounded-[2px]",
              i < filled ? (lg ? "bg-primary" : "bg-foreground/55") : "border border-foreground/15",
            )}
          />
        ))}
      </span>
      <span className="font-mono text-xs text-muted-foreground tabular-nums">
        {done}/{total}
      </span>
    </span>
  );
}

const TEMPLATE_ICON: Record<TemplateId, LucideIcon> = { lesson: GraduationCap, explainer: Lightbulb, launch: Rocket, reel: Smartphone, report: ChartColumn };

/** ideas for the quick start (marketing): cycled as the placeholder, and picked by "Surprise me" */
const IDEAS: { text: string; template: TemplateId }[] = [
  { text: "Launch video for our new app feature, with a before/after", template: "launch" },
  { text: "Weekend sale: 30% off everything, code WEEKEND30", template: "reel" },
  { text: "Campaign results: reach 1.2M, clicks up 45%, cost per lead down 18%", template: "report" },
  { text: "A 30-second reel: 3 tips to get more from our app", template: "reel" },
  { text: "How our rewards program works, in plain words", template: "explainer" },
  { text: "Refer a friend: you both get $10 off", template: "reel" },
  { text: "Customer story: how a café won back its regulars with our app", template: "explainer" },
  { text: "How to set up our app in 4 easy steps, for new customers", template: "lesson" },
];

const ACCEPT = ".pptx,.pdf,.md,.markdown,.txt,.png,.jpg,.jpeg,.webp,.gif,.svg";
const acceptable = (f: File) => ACCEPT.split(",").some((ext) => f.name.toLowerCase().endsWith(ext));

/** library shelves on the home page: remocn components (they have pre-rendered thumbnails) */
const SHELVES: { id: ComponentMeta["category"]; label: string }[] = [
  { id: "scene", label: "Scenes" },
  { id: "text", label: "Text effects" },
  { id: "background", label: "Backgrounds" },
  { id: "decor", label: "Icons" },
];

type Filter = "all" | "progress" | "done";
const ago = (iso?: string) => (iso ? formatDistanceToNowStrict(new Date(iso), { addSuffix: true }) : "");

interface Props {
  session: Session;
  onOpen: (to: HomeDestination) => void;
  onOpenProject: (id: string) => void;
  /** start a video in the studio straight from the home page */
  onStart: (start: StartRequest) => void;
  /** what the page is about: slide videos, AI pictures or AI videos (the switch at the top) */
  kind: MakeKind;
  onKindChange: (kind: MakeKind) => void;
  /** set when "New" asked for this kind: the box takes the focus */
  focusAt?: number;
  /** start an AI picture or AI film from an idea (opens its chat) */
  onStartAi: (kind: FilmKind, idea: string, choices: AiChoices) => Promise<void>;
  /** open an AI picture set or AI film */
  onOpenAi: (id: string) => void;
  /** open the library searching for something */
  onSearchLibrary: (query: string) => void;
}

/**
 * Home after sign-in: start something right here, and find your work. The switch at the top (Slides · Image · Video)
 * changes the whole page: the box's options, and below it your slide videos (and the library), or the team's AI
 * pictures or AI videos with the kie.ai balance.
 */
export function HomePage({ session, kind, onKindChange, focusAt, onOpen, onOpenProject, onStart, onStartAi, onOpenAi, onSearchLibrary }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [registry, setRegistry] = useState<Registry | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    // only this user's projects (api.projects filters by owner)
    api
      .projects()
      .then((r) => alive && setProjects(r.data))
      .catch((e) => alive && setLoadError((e as Error).message || "The server didn't respond."));
    return () => {
      alive = false;
    };
  }, [attempt]);
  // videos made before accounts existed: offered to the user to add to their account (never shown otherwise)
  const [earlier, setEarlier] = useState<ProjectSummary[]>([]);
  // the layout changes as data arrives (first video, earlier videos found): bring new sections in
  useEntrance(rootRef, [kind, projects === null, loadError, projects?.length ? "videos" : "new", earlier.length > 0]);
  useEffect(() => {
    let alive = true;
    api
      .unclaimedProjects()
      .then((list) => alive && setEarlier(list))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [attempt]);
  useEffect(() => {
    api
      .registry()
      .then(setRegistry)
      .catch(() => {});
  }, []);
  const retry = () => {
    setLoadError(null);
    setProjects(null);
    setAttempt((n) => n + 1);
  };

  const stats = useMemo(() => {
    const list = projects ?? [];
    return {
      videos: list.length,
      progress: list.filter((p) => p.stage !== "complete").length,
      done: list.filter((p) => p.stage === "complete").length,
      slides: list.reduce((n, p) => n + p.approvedCount, 0),
    };
  }, [projects]);
  const continueWith = projects?.find((p) => p.stage !== "complete") ?? null;
  const isNew = projects !== null && projects.length === 0;
  const slides = kind === "slides";
  const summary = !slides
    ? kind === "image"
      ? "Pictures for posts, banners and ads, made by AI from your words"
      : "Short AI videos with characters, voices and real motion"
    : projects === null || loadError
      ? ""
      : isNew
        ? "Describe a video below, or drop in a deck to animate"
        : `${stats.progress} in progress · ${stats.slides} slide${stats.slides === 1 ? "" : "s"} approved`;

  return (
    <div
      ref={rootRef}
      aria-label={`Home for ${session.name}`}
      className="mx-auto flex w-full max-w-7xl flex-col gap-8 px-4 py-8 sm:px-8 sm:py-10 [&_svg]:[stroke-width:1.5]"
    >
      <section data-enter className="flex flex-wrap items-end justify-between gap-4 opacity-0">
        <div>
          <h1 className="text-[28px] leading-tight font-medium">Home</h1>
          <p className="mt-1 h-5 text-sm text-muted-foreground tabular-nums">{summary}</p>
        </div>
        {slides && (
          <Button variant="outline" onClick={() => onOpen("library")}>
            <LayoutGrid /> Browse library
          </Button>
        )}
      </section>

      <QuickStart kind={kind} onKindChange={onKindChange} focusAt={focusAt} onStart={onStart} onStartAi={onStartAi} />

      {!slides ? (
        <AiWork kind={filmKindOf(kind)} onOpen={onOpenAi} />
      ) : (
        <>
          {!loadError && earlier.length > 0 && (
            <EarlierVideos
              videos={earlier}
              onAdd={(ids) => {
                claimProjects(ids);
                toast.success(`Added ${ids.length} video${ids.length === 1 ? "" : "s"} to your account`);
                setAttempt((n) => n + 1);
              }}
            />
          )}

          {loadError ? (
            <section data-enter role="alert" className="flex flex-wrap items-center gap-4 rounded-xl border border-destructive/30 bg-destructive/5 p-5 opacity-0">
              <span className="flex size-9 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
                <CircleAlert className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">Couldn&apos;t load your videos</p>
                <p className="mt-0.5 truncate text-[13px] text-muted-foreground">{loadError}</p>
              </div>
              <Button variant="outline" onClick={retry}>
                <RotateCw /> Try again
              </Button>
            </section>
          ) : projects === null ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-[88px] rounded-xl" />
              ))}
            </div>
          ) : isNew ? (
            <div className="grid gap-6 lg:grid-cols-[1fr_1.3fr]">
              <HowItWorks />
              <LibraryShelf registry={registry} onPick={onSearchLibrary} onOpenLibrary={() => onOpen("library")} />
            </div>
          ) : (
            <>
              <section aria-label="Your stats" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Stat label="Videos" value={stats.videos} active={filter === "all"} onClick={() => setFilter("all")} />
                <Stat label="In progress" value={stats.progress} active={filter === "progress"} onClick={() => setFilter(filter === "progress" ? "all" : "progress")} />
                <Stat label="Completed" value={stats.done} active={filter === "done"} onClick={() => setFilter(filter === "done" ? "all" : "done")} />
                <Stat label="Slides approved" value={stats.slides} />
              </section>

              <div className="grid gap-6 lg:grid-cols-[1.5fr_1fr]">
                <YourVideos
                  projects={projects}
                  filter={filter}
                  onFilter={setFilter}
                  onOpenProject={onOpenProject}
                  onRenamed={(id, title) => setProjects((list) => list?.map((p) => (p.id === id ? { ...p, title } : p)) ?? null)}
                  onDeleted={(id) => setProjects((list) => list?.filter((p) => p.id !== id) ?? null)}
                  onRestored={(p) => setProjects((list) => (list && !list.some((x) => x.id === p.id) ? [p, ...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : list))}
                />
                <div className="flex flex-col gap-6">
                  {continueWith ? (
                    <section data-enter aria-label="Continue editing" className="rounded-xl border bg-card p-5 opacity-0">
                      <p className="text-[13px] text-muted-foreground">Continue editing</p>
                      <p className="mt-2 truncate text-[15px] font-medium">{continueWith.title}</p>
                      <p className="mt-1 flex items-center gap-2 text-[13px] text-muted-foreground">
                        <StageLabel stage={continueWith.stage} />
                        <span aria-hidden>·</span>
                        <span>edited {ago(continueWith.updatedAt)}</span>
                      </p>
                      <div className="mt-4">
                        <Filmstrip done={continueWith.approvedCount} total={continueWith.slideCount} size="lg" />
                      </div>
                      <Button variant="outline" className="mt-4 w-full" onClick={() => onOpenProject(continueWith.id)}>
                        Continue <ArrowRight />
                      </Button>
                    </section>
                  ) : (
                    <section data-enter aria-label="All caught up" className="rounded-xl border bg-card p-5 opacity-0">
                      <p className="flex items-center gap-2 text-[15px] font-medium">
                        <span aria-hidden className="size-1.5 rounded-full bg-emerald-500" /> All caught up
                      </p>
                      <p className="mt-1 text-[13px] text-muted-foreground">Every video is complete. Describe a new one above whenever you&apos;re ready.</p>
                    </section>
                  )}
                  <LibraryShelf registry={registry} onPick={onSearchLibrary} onOpenLibrary={() => onOpen("library")} />
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

// ───────────────────────── quick start ─────────────────────────

/** what the button says for each kind */
const PLAN_LABEL: Record<MakeKind, string> = { slides: "Plan my video", image: "Plan my picture", video: "Plan my AI video" };
const DESCRIBE: Record<MakeKind, string> = { slides: "Describe your video", image: "Describe your picture", video: "Describe your AI video" };

function QuickStart({
  kind,
  onKindChange,
  focusAt,
  onStart,
  onStartAi,
}: {
  kind: MakeKind;
  onKindChange: (k: MakeKind) => void;
  focusAt?: number;
  onStart: (s: StartRequest) => void;
  onStartAi: (kind: FilmKind, idea: string, choices: AiChoices) => Promise<void>;
}) {
  // slides (the studio, as before), an AI picture, or an AI video
  const [busy, setBusy] = useState(false);
  const [picks, setPicks] = useState<AiPicks>(NO_PICKS);
  const [prompt, setPrompt] = useState("");
  const [template, setTemplate] = useState<TemplateId | null>(null);
  const [idea, setIdea] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // the placeholder cycles through ideas while the box is empty
  useEffect(() => {
    if (prompt || focused || reducedMotion()) return;
    const t = setInterval(() => setIdea((i) => (i + 1) % IDEAS.length), 3600);
    return () => clearInterval(t);
  }, [prompt, focused]);

  // "/" focuses the box from anywhere on the page
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) return;
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // "New" → Image or Video: ready to type
  useEffect(() => {
    if (focusAt) inputRef.current?.focus();
  }, [focusAt]);

  const slides = kind === "slides";
  // the ideas shown as the placeholder (and picked by "Surprise me") for the kind chosen
  const ideas = slides ? IDEAS.map((i) => i.text) : EXAMPLES[filmKindOf(kind)];
  const submit = () => {
    const text = prompt.trim();
    if (!text) {
      inputRef.current?.focus();
      return;
    }
    if (slides) return onStart({ prompt: text, options: template ? { template } : undefined });
    if (busy) return;
    setBusy(true);
    onStartAi(filmKindOf(kind), text, aiChoices(filmKindOf(kind), picks)).catch((e) => {
      toast.error((e as Error).message);
      setBusy(false);
    });
  };
  const surprise = () => {
    if (!slides) {
      setPrompt(ideas[Math.floor(Math.random() * ideas.length)]);
      inputRef.current?.focus();
      return;
    }
    const pick = IDEAS[Math.floor(Math.random() * IDEAS.length)];
    setPrompt(pick.text);
    setTemplate(pick.template);
    inputRef.current?.focus();
  };
  const takeFiles = (list: FileList | null) => {
    const files = [...(list ?? [])];
    const ok = files.filter(acceptable);
    if (files.length && !ok.length) {
      toast.error("Attach slides (.pptx, .pdf, .md, .txt) or images.");
      return;
    }
    if (ok.length) onStart({ prompt: prompt.trim(), files: ok });
  };
  const active = TEMPLATES.find((t) => t.id === template);

  return (
    <section
      data-enter
      aria-label="Start something new"
      onDragOver={(e) => {
        // slides and images can be dropped in to make a slide video
        if (!slides) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDragging(false)}
      onDrop={(e) => {
        if (!slides) return;
        e.preventDefault();
        setDragging(false);
        takeFiles(e.dataTransfer.files);
      }}
      className={cn(
        "relative overflow-hidden rounded-2xl border bg-card opacity-0 transition-colors duration-150",
        focused ? "border-foreground/25" : "hover:border-foreground/15",
        dragging && "border-dashed border-primary",
      )}
    >
      <div className="relative flex flex-col gap-4 p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2 className="text-[15px] font-medium">What do you want to make?</h2>
          <KindSwitch
            value={kind}
            onChange={(k) => {
              onKindChange(k);
              setIdea(0);
              inputRef.current?.focus();
            }}
          />
          <span className="ml-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:flex">
            <Kbd>/</Kbd> to type
          </span>
        </div>

        <div className="relative">
          <textarea
            ref={inputRef}
            id="home-prompt"
            aria-label={DESCRIBE[kind]}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            rows={2}
            className="block w-full resize-none bg-transparent text-base leading-relaxed outline-none placeholder:text-transparent sm:text-lg"
            placeholder={DESCRIBE[kind]}
          />
          {!prompt && (
            <span key={idea} aria-hidden className="pointer-events-none absolute inset-0 animate-in fade-in slide-in-from-bottom-1 duration-500 motion-reduce:animate-none text-base leading-relaxed text-muted-foreground/70 sm:text-lg">
              {(slides ? active?.placeholder?.replace(/^e\.g\.\s*/, "") : undefined) ?? ideas[idea % ideas.length]}…
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!slides && <AiOptions kind={filmKindOf(kind)} value={picks} onChange={setPicks} />}
          {slides && TEMPLATES.map((t) => {
            const Icon = TEMPLATE_ICON[t.id];
            const on = template === t.id;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={on}
                title={t.description}
                onClick={() => setTemplate(on ? null : t.id)}
                className={cn(
                  "flex h-8 items-center gap-2 rounded-lg border px-3 text-[13px] transition-[color,background-color,border-color,transform] duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:scale-[0.98]",
                  on ? "border-primary/50 bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                <Icon className={cn("size-4", on && "text-primary")} /> {t.name}
              </button>
            );
          })}
          {!slides && (
            <ImprovePrompt
              kind={filmKindOf(kind)}
              text={prompt}
              choices={aiChoices(filmKindOf(kind), picks)}
              onText={(t) => {
                setPrompt(t);
                inputRef.current?.focus();
              }}
              disabled={busy}
            />
          )}
          <button
            type="button"
            onClick={surprise}
            className="flex h-8 items-center gap-2 rounded-lg px-3 text-[13px] text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <Dices className="size-4" /> Surprise me
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          {slides ? (
            <>
              <input ref={fileRef} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => takeFiles(e.target.files)} />
              <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => fileRef.current?.click()}>
                <Upload /> Upload slides or images
              </Button>
              <span className="hidden text-xs text-muted-foreground sm:inline">or drop them here</span>
            </>
          ) : (
            <span className="text-xs text-muted-foreground">
              Nothing is spent until you approve · {aiCost(filmKindOf(kind), picks)}
            </span>
          )}
          <span className="ml-auto hidden items-center gap-1 text-xs text-muted-foreground md:flex">
            <Kbd>Enter</Kbd> to start · <Kbd>Shift</Kbd>+<Kbd>Enter</Kbd> new line
          </span>
          <Button size="lg" className="px-4" onClick={submit} disabled={!prompt.trim() || busy}>
            {PLAN_LABEL[kind]} {busy ? <Loader2 className="animate-spin" /> : <ArrowRight />}
          </Button>
        </div>
      </div>
      {dragging && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/70 backdrop-blur-sm">
          <p className="flex items-center gap-2 text-sm font-medium text-primary">
            <Upload className="size-4" /> Drop files to start
          </p>
        </div>
      )}
    </section>
  );
}

// ───────────────────────── stats ─────────────────────────

/** counts up from 0 when the value arrives or changes */
function useCountUp(value: number) {
  const [shown, setShown] = useState(0);
  const still = reducedMotion();
  useEffect(() => {
    if (still) return;
    const o = { v: 0 };
    const a = animate(o, { v: value, duration: 900, ease: "outExpo", onUpdate: () => setShown(Math.round(o.v)) });
    return () => void a.pause();
  }, [value, still]);
  return still ? value : shown;
}

function Stat({ label, value, active, onClick }: { label: string; value: number; active?: boolean; onClick?: () => void }) {
  const shown = useCountUp(value);
  const body = (
    <>
      <span className="block text-[13px] text-muted-foreground">{label}</span>
      <span className="mt-2 block text-[28px] leading-none font-medium tabular-nums">{shown}</span>
    </>
  );
  const cls = "block rounded-xl border bg-card px-5 py-4 text-left opacity-0";
  return onClick ? (
    <button
      data-enter
      onClick={onClick}
      aria-pressed={!!active}
      title={`Show ${label.toLowerCase()}`}
      className={cn(cls, "transition-colors duration-150 hover:border-foreground/20 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none", active && "border-foreground/25 bg-accent/40")}
    >
      {body}
    </button>
  ) : (
    <div data-enter className={cls}>
      {body}
    </div>
  );
}

// ───────────────────────── your videos ─────────────────────────

function YourVideos({
  projects,
  filter,
  onFilter,
  onOpenProject,
  onRenamed,
  onDeleted,
  onRestored,
}: {
  projects: ProjectSummary[];
  filter: Filter;
  onFilter: (f: Filter) => void;
  onOpenProject: (id: string) => void;
  onRenamed: (id: string, title: string) => void;
  onDeleted: (id: string) => void;
  /** a deleted video came back from the Bin (Undo) */
  onRestored: (p: ProjectSummary) => void;
}) {
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<ProjectSummary | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const q = query.trim().toLowerCase();
  const shown = projects.filter((p) => (filter === "all" || (filter === "done" ? p.stage === "complete" : p.stage !== "complete")) && (!q || p.title.toLowerCase().includes(q)));

  const rename = async (p: ProjectSummary, title: string) => {
    setRenaming(null);
    const t = title.trim();
    if (!t || t === p.title) return;
    setBusyId(p.id);
    try {
      await api.patch(p.id, { title: t });
      onRenamed(p.id, t);
      toast.success("Renamed");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };
  const remove = async () => {
    const p = toDelete;
    setToDelete(null);
    if (!p) return;
    setBusyId(p.id);
    try {
      await api.remove(p.id);
      onDeleted(p.id);
      toast.success(`Moved “${p.title}” to the Bin`, {
        description: "Restore it from the Bin within 30 days.",
        action: {
          label: "Undo",
          onClick: () =>
            void api
              .restoreFromBin(p.id)
              .then(() => {
                onRestored(p);
                toast.success(`Restored “${p.title}”`);
              })
              .catch((e: Error) => toast.error(e.message)),
        },
      });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section data-enter aria-label="Your videos" className="flex flex-col self-start rounded-xl border bg-card opacity-0">
      <header className="flex flex-wrap items-center gap-3 border-b px-5 py-3">
        <h2 className="text-[15px] font-medium">Your videos</h2>
        <div role="tablist" aria-label="Filter videos" className="flex rounded-lg bg-muted p-0.5 text-xs">
          {(
            [
              ["all", "All"],
              ["progress", "In progress"],
              ["done", "Completed"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={filter === id}
              onClick={() => onFilter(id)}
              className={cn("rounded-md px-2.5 py-1 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none", filter === id ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="relative ml-auto w-full sm:w-44">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search your videos" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} className="h-8 pl-8 text-[13px]" />
          {query && (
            <button aria-label="Clear search" onClick={() => setQuery("")} className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
              <X className="size-4" />
            </button>
          )}
        </div>
      </header>

      <ul className="flex flex-col p-2">
        {!shown.length && <li className="px-3 py-8 text-center text-[13px] text-muted-foreground">{q ? `No videos match “${query}”` : filter === "done" ? "No completed videos yet" : "Nothing in progress"}</li>}
        {shown.slice(0, 8).map((p) => {
          return (
            <li key={p.id} className="group relative flex items-center gap-1 rounded-lg transition-colors duration-150 hover:bg-accent/60">
              {renaming === p.id ? (
                <form
                  className="flex h-14 flex-1 items-center gap-3 px-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void rename(p, new FormData(e.currentTarget).get("title") as string);
                  }}
                >
                  <Input
                    name="title"
                    defaultValue={p.title}
                    autoFocus
                    onFocus={(e) => e.currentTarget.select()}
                    maxLength={120}
                    aria-label="New title"
                    className="h-8"
                    onKeyDown={(e) => e.key === "Escape" && setRenaming(null)}
                    onBlur={(e) => void rename(p, e.target.value)}
                  />
                </form>
              ) : (
                <button onClick={() => onOpenProject(p.id)} className="flex h-14 min-w-0 flex-1 items-center gap-4 rounded-lg px-3 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{p.title}</span>
                      {busyId === p.id && <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />}
                    </span>
                    <span className="mt-1 flex items-center gap-2 text-[13px] text-muted-foreground">
                      <StageLabel stage={p.stage} />
                      <span aria-hidden>·</span>
                      <span>{ago(p.updatedAt)}</span>
                    </span>
                  </span>
                  <span className="hidden shrink-0 sm:flex">
                    <Filmstrip done={p.approvedCount} total={p.slideCount} />
                  </span>
                </button>
              )}
              {renaming !== p.id && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="mr-1 size-8 shrink-0 text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100" aria-label={`More for ${p.title}`}>
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-44">
                    <DropdownMenuItem onSelect={() => onOpenProject(p.id)}>
                      <ExternalLink /> Open
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setRenaming(p.id)}>
                      <PenLine /> Rename
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => setToDelete(p)}>
                      <Trash2 /> Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </li>
          );
        })}
        {shown.length > 8 && <li className="px-3 pt-1 pb-2 text-xs text-muted-foreground">{shown.length - 8} more · search to find them</li>}
      </ul>

      <AlertDialog open={!!toDelete} onOpenChange={(o) => !o && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{toDelete?.title}”?</AlertDialogTitle>
            <AlertDialogDescription>The video moves to the Bin with its slides, chat history and uploaded media. You can restore it from the Bin for 30 days, then it is deleted for good.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              Delete video
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

// ───────────────────────── library shelf ─────────────────────────

function LibraryShelf({ registry, onPick, onOpenLibrary }: { registry: Registry | null; onPick: (query: string) => void; onOpenLibrary: () => void }) {
  const [shelf, setShelf] = useState<ComponentMeta["category"]>("scene");
  const [seed, setSeed] = useState(0);
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const pool = useMemo(() => (registry?.components ?? []).filter((c) => c.framework === "remocn" && c.category === shelf && !failed.has(c.id)), [registry, shelf, failed]);
  // four picks: stable for a given seed, new ones on shuffle
  const picks = useMemo(() => {
    if (!pool.length) return [];
    const start = (seed * 7 + 3) % pool.length;
    return Array.from({ length: Math.min(4, pool.length) }, (_, i) => pool[(start + i * Math.max(1, Math.floor(pool.length / 4))) % pool.length]);
  }, [pool, seed]);
  const fail = useCallback((id: string) => setFailed((s) => new Set(s).add(id)), []);

  return (
    <section data-enter aria-label="From the library" className="rounded-xl border bg-card opacity-0">
      <header className="flex items-center gap-2 border-b px-5 py-3">
        <h2 className="text-[15px] font-medium">From the library</h2>
        <Button variant="ghost" size="icon" className="size-8 text-muted-foreground" aria-label="Show other components" title="Shuffle" onClick={() => setSeed((s) => s + 1)}>
          <Shuffle className="size-4" />
        </Button>
        <Button variant="ghost" size="sm" className="-mr-2 ml-auto h-8 text-[13px] text-muted-foreground" onClick={onOpenLibrary}>
          View all <ArrowRight />
        </Button>
      </header>
      <div className="flex gap-1 overflow-x-auto px-4 pt-4 [scrollbar-width:none]" role="tablist" aria-label="Library shelf">
        {SHELVES.map((s) => (
          <button
            key={s.id}
            role="tab"
            aria-selected={shelf === s.id}
            onClick={() => {
              setShelf(s.id);
              setSeed(0);
            }}
            className={cn(
              "h-7 shrink-0 rounded-md px-2.5 text-xs transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              shelf === s.id ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
          >
            {s.label}
          </button>
        ))}
      </div>
      <ul className="grid grid-cols-2 gap-3 p-4">
        {!registry && Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="aspect-video rounded-lg" />)}
        {picks.map((c) => (
          <li key={c.id} className="animate-in fade-in duration-300 motion-reduce:animate-none">
            <button onClick={() => onPick(c.name)} className="group block w-full text-left focus-visible:outline-none" title={c.description}>
              <span className="relative block aspect-video overflow-hidden rounded-lg border bg-muted transition-colors duration-150 group-hover:border-foreground/25 group-focus-visible:ring-2 group-focus-visible:ring-ring">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/remocn-thumbs/${c.id.slice("remocn.".length)}.jpg`}
                  alt=""
                  loading="lazy"
                  onError={() => fail(c.id)}
                  className="size-full object-cover"
                />
                <span className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-gradient-to-t from-black/70 to-transparent px-2 pt-4 pb-1.5 text-xs text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                  <Search className="size-3.5" /> Open in library
                </span>
              </span>
              <span className="mt-2 block truncate text-[13px] text-muted-foreground transition-colors duration-150 group-hover:text-foreground">{c.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function HowItWorks() {
  const steps: { icon: LucideIcon; title: string; body: string }[] = [
    { icon: MessageSquareText, title: "Describe your video", body: "Type an idea above, or drop in a deck, PDF or screenshots." },
    { icon: ListChecks, title: "Approve the outline", body: "The AI director drafts one beat per slide for you to adjust." },
    { icon: CircleCheck, title: "Review each slide", body: "Approve it or ask for changes in plain words, then export one HTML file." },
  ];
  return (
    <section data-enter aria-label="How it works" className="self-start rounded-xl border bg-card p-5 opacity-0">
      <h2 className="text-[15px] font-medium">Your first video in three steps</h2>
      <ol className="mt-4 flex flex-col gap-4">
        {steps.map((s, i) => (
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
      <p className="mt-5 flex items-center gap-1.5 text-[13px] text-muted-foreground">
        Press <Kbd>/</Kbd> to jump to the box above
      </p>
    </section>
  );
}

// ───────────────────────── earlier videos ─────────────────────────

/** Videos made before accounts existed: the user reviews them and adds the ones that are theirs. */
function EarlierVideos({ videos, onAdd }: { videos: ProjectSummary[]; onAdd: (ids: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  const all = picked.size === videos.length;
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <section data-enter aria-label="Earlier videos" className="flex flex-wrap items-center gap-4 rounded-xl border border-dashed bg-card/60 px-5 py-4 opacity-0">
      <span className="flex size-9 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <History className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">
          {videos.length} earlier video{videos.length === 1 ? "" : "s"} found
        </p>
        <p className="mt-0.5 text-[13px] text-muted-foreground">Made before sign-in, so they aren&apos;t linked to an account yet. Add the ones that are yours to see them here.</p>
      </div>
      <div className="flex gap-2">
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setHidden(true)}>
          Not now
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setPicked(new Set(videos.map((v) => v.id)));
            setOpen(true);
          }}
        >
          Review videos
        </Button>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add earlier videos</DialogTitle>
            <DialogDescription>Pick the videos that are yours. Once added, they appear in your videos and in the studio — and no other account is offered them.</DialogDescription>
          </DialogHeader>
          <label className="flex items-center gap-2.5 border-b pb-2 text-xs font-medium">
            <input type="checkbox" className="size-4 accent-[var(--color-primary)]" checked={all} onChange={() => setPicked(all ? new Set() : new Set(videos.map((v) => v.id)))} />
            Select all ({videos.length})
          </label>
          <ul className="-mx-2 min-h-0 flex-1 overflow-y-auto">
            {videos.map((v) => (
              <li key={v.id}>
                <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-accent/60">
                  <input type="checkbox" className="size-4 shrink-0 accent-[var(--color-primary)]" checked={picked.has(v.id)} onChange={() => toggle(v.id)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{v.title}</span>
                    <span className="mt-0.5 flex items-center gap-2 text-[13px] text-muted-foreground">
                      <StageLabel stage={v.stage} />
                      <span aria-hidden>·</span>
                      <span>
                        <span className="font-mono text-xs tabular-nums">{v.approvedCount}/{v.slideCount}</span> slides
                      </span>
                      <span aria-hidden>·</span>
                      <span>{ago(v.updatedAt)}</span>
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!picked.size}
              onClick={() => {
                setOpen(false);
                onAdd([...picked]);
              }}
            >
              Add {picked.size || ""} to my videos
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
