import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Clapperboard,
  Download,
  Image as ImageIcon,
  Loader2,
  MapPin,
  Mic,
  Music,
  Palette,
  RefreshCw,
  Smartphone,
  ScanSearch,
  Send,
  Sparkles,
  Square,
  TriangleAlert,
  Upload,
  Video,
  WandSparkles,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useFilm, type StepReport } from "@/hooks/use-film";
import { brandApi, brandAssetUrl } from "@/lib/brand-api";
import { exportUrl, filmsApi, itemUrl, takeFirstMessage, type KieStatus } from "@/lib/films-api";
import { cn } from "@/lib/utils";
import { brandIsSetUp, filmMusic, type BrandKit } from "@backend/lib/brand-types";
import { planSeconds } from "@backend/lib/film/plan";
import {
  CHECKS,
  creditsLabel,
  ELEVENLABS_VOICES,
  estimateCredits,
  GRAPHIC_KINDS,
  hasProblem,
  isFilmedShot,
  isScreenShot,
  pictureIsRight,
  planLanguage,
  stagesOf,
  styleOf,
  type Film,
  type FilmCharacter,
  type FilmChatMessage,
  type FilmItem,
  type FilmItemKind,
  type FilmKind,
  type FilmRedo,
  type FilmShot,
  type FilmStage,
  type FilmVideoFix,
  VIDEO_MODEL_IDS,
  VIDEO_MODELS,
} from "@backend/lib/film/types";
import { VOICES } from "@backend/lib/voice/voices";
import { BrandKitSheet } from "./brand-kit";
import { ImprovePrompt } from "./improve-prompt";
import { KieBudget } from "./budget";
import { Pick } from "./films-page";
import { StepConfirmDialog } from "./step-confirm";

/**
 * AI films as a conversation: the person says what they want, the AI director writes the plan (characters, places,
 * shots), and each step is approved before the next starts — plan → pictures → storyboard → videos → film. Changes are
 * asked for in the chat; what has to be made again is offered as one button, with its cost.
 *
 * AI images use the same conversation with fewer steps: the art director describes the picture(s), then they're made
 * (each picture is a "shot" whose "frame" is the picture).
 */

const STAGE_LABEL: Record<FilmStage, string> = { plan: "Plan", looks: "Characters & places", frames: "Storyboard", clips: "Videos", final: "Film" };
const IMAGE_STAGE_LABEL: Partial<Record<FilmStage, string>> = { plan: "Idea", frames: "Pictures" };
const stageLabel = (kind: FilmKind, s: FilmStage) => (kind === "image" ? IMAGE_STAGE_LABEL[s] : undefined) ?? STAGE_LABEL[s];
const WHAT: Record<FilmItemKind, string> = { look: "pictures", frame: "storyboard pictures", clip: "videos", voice: "narration" };
const whatOf = (film: Film, kind: FilmItemKind) => (film.kind === "image" ? (kind === "look" ? "photos" : "pictures") : WHAT[kind]);
/** ideas to start from (a click puts one in the message box) */
// examples for the marketing team: ads, offers, posts and banners
export const FILM_EXAMPLES = [
  "A 30-second ad for our water bottle: a tired office worker gets her energy back after a sip",
  "A 15-second vertical reel for our festive sale: a family unwraps gifts, a cheerful voice says 30% off this weekend only",
  "A 15-second vertical reel showing our product on a kitchen table, morning light, ending on our logo",
];
export const IMAGE_EXAMPLES = [
  'An Instagram post: our water bottle on a sunny office desk next to a laptop, with the headline "Stay fresh all day"',
  'A story for our weekend offer: a happy shopper with bags, with the words "Double points this weekend"',
  'A wide website banner for our summer sale: a bright beach scene with the words "Summer Sale"',
];
export const EXAMPLES: Record<FilmKind, string[]> = { film: FILM_EXAMPLES, image: IMAGE_EXAMPLES };

type QueueStep = { kind: FilmItemKind; targets: string[] } | "export";

export function FilmChat({
  filmId,
  kie,
  onKie,
  onBack,
}: {
  filmId: string;
  kie: KieStatus | null;
  onKie: (s: KieStatus) => void;
  /** back to where it's listed (Home, on its kind) */
  onBack: (kind: FilmKind) => void;
}) {
  const { film, setFilm, save, make, confirm, setConfirm, reports } = useFilm(filmId, onKie);
  const [pending, setPending] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [exporting, setExporting] = useState(false);
  // the team's brand kit (a video's director reads it; the final edit uses its logo, colours, app screens and music)
  const [brand, setBrand] = useState<BrandKit | null>(null);
  const [brandOpen, setBrandOpen] = useState(false);
  useEffect(() => {
    brandApi.get().then(setBrand, () => undefined);
  }, []);
  const abort = useRef<AbortController | null>(null);
  // steps that run one after the other (each needs the one before it): pictures → storyboard → videos → film
  const queue = useRef<QueueStep[]>([]);
  const current = useRef<{ kind: FilmItemKind; targets: string[]; since: string } | null>(null);

  /** `fix`: sent by "Fix it" on a shot's video */
  const send = async (text: string, fix?: FilmVideoFix) => {
    const t = text.trim();
    if (t.length < 2 || abort.current) return;
    const ac = new AbortController();
    abort.current = ac;
    setPending(t);
    setDraft("");
    try {
      setFilm(await filmsApi.chat(filmId, t, ac.signal, fix));
    } catch (e) {
      if (!ac.signal.aborted) toast.error((e as Error).message, { duration: 10_000 });
      setDraft(t);
    } finally {
      abort.current = null;
      setPending(null);
    }
  };

  // a film opened right after it was created: send the idea it was started with (taken once)
  const loaded = !!film;
  useEffect(() => {
    if (!loaded) return;
    const first = takeFirstMessage(filmId);
    if (first) void Promise.resolve().then(() => send(first));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the film has loaded
  }, [loaded, filmId]);

  const putTogether = async () => {
    setExporting(true);
    try {
      const r = await filmsApi.exportFilm(filmId);
      for (const w of [...r.warnings, ...(r.missing.length ? [`Left out (no video yet): ${r.missing.join(", ")}`] : [])]) toast.warning(w, { duration: 10_000 });
      toast.success(`Your film is ready: ${r.seconds} s. Putting it together is free.`);
      setFilm(await filmsApi.get(filmId));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setExporting(false);
    }
  };

  /** run the next queued step once nothing is being made (stops when the step before didn't work) */
  const advance = async (f: Film) => {
    // let the render that noticed the change finish first
    await Promise.resolve();
    const cur = current.current;
    if (cur) {
      current.current = null;
      const bad = cur.targets.filter((t) => {
        const made = f.items.filter((i) => i.kind === cur.kind && i.target === t && i.createdAt >= cur.since);
        return !made.length || made.some((i) => i.status !== "done");
      });
      if (bad.length) {
        queue.current = [];
        toast.warning(`${bad.length} of the ${whatOf(f, cur.kind)} didn't work, so the next step wasn't started. Try that one again.`, { duration: 10_000 });
        return;
      }
    }
    const next = queue.current.shift();
    if (!next) return;
    if (next === "export") return void putTogether();
    current.current = { ...next, since: new Date(Date.now() - 2000).toISOString() };
    if (!(await make(next.kind, next.targets, whatOf(f, next.kind), false))) {
      current.current = null;
      queue.current = [];
    }
  };
  // the continuity tool looking at a whole phase (and making flagged shots again) counts as making: the next phase waits
  const running = (film?.items.some((i) => i.status === "running") || film?.continuity?.some((c) => c.status === "running" && c.phase !== "final")) ?? false;
  useEffect(() => {
    if (!film || running || (!current.current && !queue.current.length)) return;
    void advance(film);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when what's being made changes
  }, [film, running]);

  /** start these steps in order; `ask`: confirm the total first (with `warn` above it) */
  const runSteps = (steps: QueueStep[], ask: { title: string; credits: number; warn?: string } | null) => {
    const go = () => {
      // a step with nothing to make (e.g. every shot shows an app screen) is skipped, not treated as a failure
      queue.current = steps.filter((x) => x === "export" || x.targets.length > 0);
      if (film && !running) void advance(film);
    };
    if (!ask || ask.credits <= 0) return go();
    setConfirm({ title: ask.title, text: `${ask.warn ? `${ask.warn} ` : ""}About ${creditsLabel(ask.credits)} from the team's kie.ai balance.`, go });
  };

  if (!film)
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        <Loader2 className="animate-spin" />
      </div>
    );

  const spent = film.spent.reduce((t, s) => t + s.credits, 0);
  const image = film.kind === "image";
  const stageIndex = stagesOf(film.kind).indexOf(film.stage);
  return (
    <div className="mx-auto flex h-full max-w-[1500px] flex-col gap-3 p-3 md:p-4">
      <header className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="icon" onClick={() => onBack(film.kind)} aria-label="Back to home" title="Back to home">
          <ArrowLeft />
        </Button>
        <h1 className="min-w-0 truncate text-lg font-semibold">{film.title}</h1>
        {film.plan && (
          <Badge variant="secondary">
            {styleOf(film.style).label} · {film.aspect} · {image ? `${film.plan.shots.length} ${film.plan.shots.length === 1 ? "picture" : "pictures"}` : `${planSeconds(film.plan)} s`}
          </Badge>
        )}
        <span className="ml-auto text-sm text-muted-foreground">
          {image ? "Spent on these pictures" : "This film so far"}: <b className="text-foreground">{creditsLabel(spent)}</b>
        </span>
        {!image && (
          <Button size="sm" variant="outline" onClick={() => setBrandOpen(true)} title="Your brand name, what the product does, logo, colours, app screens and music: used in every video">
            <Palette /> Brand kit{brand && !brandIsSetUp(brand) ? " (not set up)" : ""}
          </Button>
        )}
      </header>
      <KieBudget status={kie} onChange={onKie} compact />
      <Stepper film={film} onGo={(stage) => void save({ stage })} />
      {!image && <ContinuityLine film={film} />}

      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(320px,400px)_minmax(0,1fr)]">
        <ChatPanel
          film={film}
          brand={brand}
          onBrand={() => setBrandOpen(true)}
          reports={reports}
          pending={pending}
          draft={draft}
          setDraft={setDraft}
          onSend={(t) => void send(t)}
          onStop={() => abort.current?.abort()}
          onRedo={(redo) => {
            const steps = (["look", "frame", "clip"] as const)
              .map((kind) => ({ kind, targets: redo.filter((r) => r.kind === kind).map((r) => r.target) }))
              .filter((s) => s.targets.length);
            runSteps(steps, { title: `Make ${redo.length} ${redo.length === 1 ? "thing" : "things"} again?`, credits: redoCost(film, redo) });
          }}
        />
        <section className="flex min-h-0 flex-col gap-3 overflow-y-auto rounded-xl border bg-card p-3 md:p-4">
          {!film.plan ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-sm text-muted-foreground">
              <WandSparkles className="size-8 text-primary" />
              {image
                ? pending
                  ? "The art director is describing your picture…"
                  : "The description of your picture will appear here. Tell the art director what you want in the chat."
                : pending
                  ? "The director is writing your plan…"
                  : "Your plan will appear here. Tell the director about your video in the chat."}
            </div>
          ) : image && film.stage === "plan" ? (
            <PicturesPlan
              film={film}
              setFilm={setFilm}
              busy={!!pending}
              onApprove={() => void save({ stage: "frames" }).then(() => runSteps([{ kind: "frame", targets: missing(film, "frame") }], null))}
            />
          ) : image ? (
            <ItemsStage
              film={film}
              setFilm={setFilm}
              kind="frame"
              intro="Your pictures. Redo any that aren't right (only that one is charged again), or ask for a change in the chat. Download the ones you like."
              onMake={(targets) => void make("frame", targets, whatOf(film, "frame"))}
            />
          ) : film.stage === "plan" ? (
            <PlanStage film={film} busy={!!pending} onApprove={() => void save({ stage: "looks" }).then(() => runSteps([{ kind: "look", targets: missing(film, "look") }], null))} />
          ) : film.stage === "looks" ? (
            <ItemsStage
              film={film}
              setFilm={setFilm}
              kind="look"
              intro="The pictures every shot is drawn from, so the characters, products and places look the same all the way through. Redo any that aren't right, or upload a real photo of your product."
              onMake={(targets) => void make("look", targets, WHAT.look)}
              next={{
                label: "Approve & make the storyboard",
                credits: missing(film, "frame").reduce((t, id) => t + estimateCredits("frame", film.settings, shotOf(film, id)), 0),
                go: () => void save({ stage: "frames" }).then(() => runSteps([{ kind: "frame", targets: missing(film, "frame") }], null)),
              }}
            />
          ) : film.stage === "frames" ? (
            <ItemsStage
              film={film}
              setFilm={setFilm}
              kind="frame"
              intro="The first picture of each shot. Each one continues from the shot before, in the same place. Each is checked against its shot; look at them too: a video made from a wrong picture is wasted."
              onMake={(targets) => void make("frame", targets, WHAT.frame)}
              onFix={(t, fix) => void send(t, fix)}
              fixing={!!pending}
              next={{
                label: "Approve & make the videos",
                credits: missing(film, "clip").reduce((t, id) => t + estimateCredits("clip", film.settings, shotOf(film, id)), 0),
                go: () =>
                  void save({ stage: "clips" }).then(() =>
                    runSteps([{ kind: "clip", targets: missing(film, "clip") }], {
                      title: `Make ${missing(film, "clip").length} videos?`,
                      credits: missing(film, "clip").reduce((t, id) => t + estimateCredits("clip", film.settings, shotOf(film, id)), 0),
                      warn: badPictures(film, missing(film, "clip")),
                    }),
                  ),
              }}
            />
          ) : film.stage === "clips" ? (
            <ItemsStage
              film={film}
              setFilm={setFilm}
              kind="clip"
              intro="Each shot brought to life, with the characters' voices when they speak. Each video is checked against its shot. Redo any that went wrong (only that one is charged again)."
              onMake={(targets) => void make("clip", targets, WHAT.clip)}
              onFix={(t, fix) => void send(t, fix)}
              fixing={!!pending}
              onVideoModel={(videoModel) => void save({ settings: { videoModel } })}
              next={{
                label: "Approve & finish the film",
                credits: missing(film, "voice").reduce((t, id) => t + estimateCredits("voice", film.settings, shotOf(film, id)), 0),
                go: () => void save({ stage: "final" }).then(() => runSteps([...(missing(film, "voice").length ? [{ kind: "voice" as const, targets: missing(film, "voice") }] : []), "export"], null)),
              }}
            />
          ) : (
            <FinalStage film={film} brand={brand} onBrand={() => setBrandOpen(true)} save={save} exporting={exporting || (running && film.items.some((i) => i.kind === "voice" && i.status === "running"))} onVoices={(t) => void make("voice", t, WHAT.voice)} onExport={() => void putTogether()} />
          )}
          {stageIndex > 0 && film.stage !== "final" && (
            <p className="text-xs text-muted-foreground">
              {image
                ? "Want to change something? Say it in the chat, e.g. “make the background blue” or “add the words Summer Sale at the top”."
                : "Want to change something? Say it in the chat, e.g. “show our logo at the end” or “in shot 2 she opens the cap first”."}
            </p>
          )}
        </section>
      </div>
      <StepConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
      {!image && <BrandKitSheet open={brandOpen} onOpenChange={setBrandOpen} brand={brand} onChange={setBrand} />}
    </div>
  );
}

// ───────────── helpers ─────────────

const shotOf = (film: Film, id: string) => film.plan!.shots.find((s) => s.id === id)!;
const isChosen = (film: Film, kind: FilmItemKind, target: string) => film.items.some((i) => i.kind === kind && i.target === target && i.chosen && i.status === "done");

/** targets of a step that have nothing chosen yet (and could be made now) */
function missing(film: Film, kind: FilmItemKind): string[] {
  const plan = film.plan;
  if (!plan) return [];
  const running = (t: string) => film.items.some((i) => i.kind === kind && i.target === t && i.status === "running");
  if (kind === "look") return plan.characters.filter((c) => !isChosen(film, "look", c.id) && !running(c.id)).map((c) => c.id);
  return plan.shots
    .filter((s) => !isChosen(film, kind, s.id) && !running(s.id))
    .filter((s) => (kind === "voice" ? s.narration.trim() : !isScreenShot(s)))
    .filter((s) => (kind === "clip" ? isChosen(film, "frame", s.id) : true))
    .map((s) => s.id);
}

/** "Shot 1's and shot 3's pictures have a problem the checker found…" for the shots about to get videos ("" when none) */
function badPictures(film: Film, shots: string[]): string {
  const n = shots
    .filter((id) => hasProblem(film.items.find((i) => i.kind === "frame" && i.target === id && i.chosen && i.status === "done")))
    .map((id) => film.plan!.shots.findIndex((s) => s.id === id) + 1);
  if (!n.length) return "";
  const which = n.length === 1 ? `Shot ${n[0]}’s picture has` : `The pictures of shots ${n.slice(0, -1).join(", ")} and ${n.at(-1)} have`;
  return `Careful: ${which} a problem the checker found, and a video usually keeps it. Fix ${n.length === 1 ? "it" : "them"} first, or press Ignore on the warning if the checker is wrong.`;
}

/** the chat message "Fix it" sends: the problems the checker found, for the director to change the shot */
function fixMessage(film: Film, item: FilmItem): string {
  const n = film.plan!.shots.findIndex((s) => s.id === item.target) + 1;
  const what = item.kind === "frame" ? "storyboard picture" : "video";
  const problems = (item.check?.issues ?? []).map((i) => `${CHECKS[i.check]}: ${i.note.replace(/[.\s]+$/, "")}`).join("; ");
  const fix = item.check?.fix ? ` It should show: ${item.check.fix}` : "";
  // a video whose storyboard picture is right: the picture stays, only the video is made again
  const frame = film.items.find((i) => i.kind === "frame" && i.target === item.target && i.chosen && i.status === "done");
  const keep = item.kind === "clip" && pictureIsRight(frame) ? " Keep the storyboard picture as it is (it was checked and looks right): only the video needs to be made again." : "";
  return `The checker found problems in shot ${n}’s ${what}: ${problems}.${fix} Rewrite shot ${n}’s description cleanly so it simply describes the right version, and keep everything else the same.${keep}`;
}

function redoCost(film: Film, redo: FilmRedo[]): number {
  return redo.reduce((t, r) => t + (r.kind === "look" ? estimateCredits("look", film.settings) : estimateCredits(r.kind, film.settings, shotOf(film, r.target))), 0);
}

function wholeFilmCost(film: Film): number {
  const plan = film.plan!;
  const s = film.settings;
  return plan.characters.length * estimateCredits("look", s) + plan.shots.reduce((t, x) => t + estimateCredits("frame", s, x) + estimateCredits("clip", s, x) + (x.narration.trim() ? estimateCredits("voice", s, x) : 0), 0);
}

/** the picture box for each size */
const BOX: Record<Film["aspect"], string> = { "16:9": "aspect-video", "9:16": "aspect-[9/16]", "1:1": "aspect-square", "4:5": "aspect-[4/5]" };

/** the grid of cards: tall pictures in more columns; a single picture large */
function gridOf(film: Film, kind: FilmItemKind, count: number): string {
  if (kind === "look") return "sm:grid-cols-2 xl:grid-cols-3";
  if (film.kind === "image" && count === 1) return film.aspect === "16:9" ? "max-w-3xl" : "max-w-md";
  if (film.aspect === "16:9") return "md:grid-cols-2";
  if (film.aspect === "9:16") return "grid-cols-2 md:grid-cols-3 xl:grid-cols-4";
  return "grid-cols-2 xl:grid-cols-3";
}

const fileName = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "picture";

/** the chosen version, else the newest one (being made, or failed) */
function shownItem(film: Film, kind: FilmItemKind, target: string): FilmItem | undefined {
  const all = film.items.filter((i) => i.kind === kind && i.target === target);
  const newest = all.at(-1);
  if (newest?.status === "running") return newest;
  return all.find((i) => i.chosen && i.status === "done") ?? newest;
}

// ───────────── header: the steps ─────────────

const CONTINUITY_PHASE = { frame: "Storyboard", clip: "Videos", final: "Finished film" } as const;

/**
 * The continuity tool's latest look (lib/film/continuity.ts): the same people and objects from shot to shot. While a
 * phase is being looked at (or flagged shots made again) the next phase waits; afterwards it says how it went.
 */
function ContinuityLine({ film }: { film: Film }) {
  const order = { frame: 0, clip: 1, final: 2 } as const;
  const c = [...(film.continuity ?? [])].sort((a, b) => order[b.phase] - order[a.phase] || b.createdAt.localeCompare(a.createdAt))[0];
  if (!c) return null;
  const phase = CONTINUITY_PHASE[c.phase];
  const shots = (n: number) => `${n} shot${n === 1 ? "" : "s"}`;
  const [Icon, tone, text] =
    c.status === "running"
      ? [Loader2, "text-muted-foreground", c.round > 1 && c.note ? `${phase}: ${c.note}` : `${phase}: checking that characters and objects match from shot to shot…`]
      : c.status === "passed"
        ? [CircleCheck, "text-emerald-600 dark:text-emerald-400", `${phase}: characters and objects match from shot to shot.`]
        : c.status === "fixed"
          ? [CircleCheck, "text-emerald-600 dark:text-emerald-400", `${phase}: ${shots(c.issues.length)} made again, and now they match.`]
          : c.status === "failed"
            ? [TriangleAlert, "text-amber-600 dark:text-amber-400", `${phase}: ${shots(c.issues.length)} still don't match: ${c.issues.map((i) => `${film.plan?.shots.find((s) => s.id === i.shot)?.title || i.shot}: ${i.note}`).join(" · ")}`]
            : [ScanSearch, "text-muted-foreground", `${phase} · continuity: ${c.note ?? "not checked."}`];
  return (
    <p className={cn("flex items-start gap-2 text-[13px]", tone)} title={c.note ?? undefined}>
      <Icon className={cn("mt-0.5 size-4 shrink-0", c.status === "running" && "animate-spin")} />
      <span className="min-w-0">{text}</span>
    </p>
  );
}

function Stepper({ film, onGo }: { film: Film; onGo: (stage: FilmStage) => void }) {
  const stages = stagesOf(film.kind);
  const at = stages.indexOf(film.stage);
  return (
    <ol className="flex flex-wrap items-center gap-1 text-sm">
      {stages.map((s, i) => (
        <li key={s} className="flex items-center gap-1">
          {i > 0 && <ChevronRight className="size-4 text-muted-foreground" />}
          <button
            disabled={i > at}
            onClick={() => onGo(s)}
            className={cn(
              "rounded-full px-3 py-1 transition-colors",
              i === at ? "bg-primary text-primary-foreground" : i < at ? "bg-primary/10 text-foreground hover:bg-primary/20" : "text-muted-foreground",
            )}
            title={i < at ? `Go back to: ${stageLabel(film.kind, s)}` : undefined}
          >
            {i < at && <Check className="mr-1 inline size-3.5" />}
            {i + 1}. {stageLabel(film.kind, s)}
          </button>
        </li>
      ))}
    </ol>
  );
}

// ───────────── the conversation ─────────────

function ChatPanel({
  film,
  brand,
  onBrand,
  reports,
  pending,
  draft,
  setDraft,
  onSend,
  onStop,
  onRedo,
}: {
  film: Film;
  brand: BrandKit | null;
  onBrand: () => void;
  reports: StepReport[];
  pending: string | null;
  draft: string;
  setDraft: (v: string) => void;
  onSend: (t: string) => void;
  onStop: () => void;
  onRedo: (redo: FilmRedo[]) => void;
}) {
  const end = useRef<HTMLDivElement>(null);
  const thread: ({ type: "msg"; m: FilmChatMessage; last: boolean } | { type: "report"; r: StepReport })[] = [
    ...film.chat.map((m, i) => ({ type: "msg" as const, m, last: i === film.chat.length - 1 })),
    ...reports.map((r) => ({ type: "report" as const, r })),
  ].sort((a, b) => (a.type === "msg" ? a.m.at : a.r.at).localeCompare(b.type === "msg" ? b.m.at : b.r.at));
  const count = thread.length + (pending ? 1 : 0);
  // (newer browsers return a promise from scrollIntoView: it must not be the effect's return value)
  useEffect(() => {
    void end.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [count]);

  return (
    <section className="flex min-h-[420px] flex-col rounded-xl border bg-card">
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {!film.chat.length && !pending && (
          <div className="space-y-3 text-sm">
            <Bubble role="assistant">
              {film.kind === "image"
                ? "Hi! Tell me about your picture: what's in it, where it will be posted, and any words it should show. I’ll describe it for you to approve before anything is made."
                : "Hi! Tell me about your video: who is in it, what happens, how long it should be, and where it will be posted. I’ll write the characters, places and shots for you to approve."}
            </Bubble>
            {film.kind === "film" && brand && !brandIsSetUp(brand) && (
              <div className="flex flex-col gap-1.5 rounded-lg border border-dashed p-2.5 text-xs text-muted-foreground">
                <span>Tip: set up the brand kit first (your brand name, what your product does, logo, app screens and music). Then the director doesn’t have to guess, and your videos end with your logo.</span>
                <Button size="xs" variant="outline" className="self-start" onClick={onBrand}>
                  <Palette /> Set up the brand kit
                </Button>
              </div>
            )}
            <div className="flex flex-col gap-2">
              {EXAMPLES[film.kind].map((e) => (
                <button key={e} onClick={() => setDraft(e)} className="rounded-lg border px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground">
                  {e}
                </button>
              ))}
            </div>
          </div>
        )}
        {thread.map((x) =>
          x.type === "report" ? (
            <p key={`r-${x.r.at}`} className={cn("rounded-lg px-3 py-2 text-xs", x.r.failed ? "bg-amber-500/10 text-amber-700 dark:text-amber-300" : "bg-primary/10")}>
              {x.r.text}
            </p>
          ) : (
            <Bubble key={`m-${x.m.at}-${x.m.role}`} role={x.m.role}>
              {x.m.text}
              {x.m.redo && x.last && <RedoOffer film={film} redo={x.m.redo} onRedo={onRedo} />}
            </Bubble>
          ),
        )}
        {pending && (
          <>
            <Bubble role="user">{pending}</Bubble>
            <Bubble role="assistant">
              <span className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Thinking… this can take up to a minute.
                <Button size="xs" variant="ghost" onClick={onStop}>
                  <Square /> Stop
                </Button>
              </span>
            </Bubble>
          </>
        )}
        <div ref={end} />
      </div>
      <form
        className="flex items-end gap-2 border-t p-2"
        onSubmit={(e) => {
          e.preventDefault();
          onSend(draft);
        }}
      >
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSend(draft);
            }
          }}
          rows={2}
          maxLength={6000}
          placeholder={film.plan ? "Ask for a change…" : film.kind === "image" ? "Describe your picture…" : "Describe your video…"}
          className="max-h-40 min-h-11 resize-none"
          disabled={!!pending}
        />
        {!film.plan && <ImprovePrompt compact kind={film.kind} text={draft} onText={setDraft} disabled={!!pending} />}
        <Button type="submit" size="icon" disabled={!!pending || draft.trim().length < 2} aria-label="Send">
          <Send />
        </Button>
      </form>
    </section>
  );
}

function Bubble({ role, children }: { role: FilmChatMessage["role"]; children: React.ReactNode }) {
  return (
    <div className={cn("flex", role === "user" ? "justify-end" : "justify-start")}>
      <div className={cn("max-w-[90%] rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap", role === "user" ? "rounded-br-sm bg-primary text-primary-foreground" : "rounded-bl-sm bg-muted")}>{children}</div>
    </div>
  );
}

/** "Make again: Snowy's picture, shot 2's picture and video · 38 credits" */
function RedoOffer({ film, redo, onRedo }: { film: Film; redo: FilmRedo[]; onRedo: (r: FilmRedo[]) => void }) {
  const plan = film.plan;
  if (!plan) return null;
  const name = (r: FilmRedo) => {
    if (r.kind === "look") return `${plan.characters.find((c) => c.id === r.target)?.name ?? r.target}’s picture`;
    const n = plan.shots.findIndex((s) => s.id === r.target) + 1;
    if (film.kind === "image") return plan.shots.length === 1 ? "the picture" : `picture ${n}`;
    return `shot ${n}’s ${r.kind === "frame" ? "picture" : "video"}`;
  };
  return (
    <div className="mt-2 flex flex-col gap-1.5 border-t border-foreground/10 pt-2">
      <span className="text-xs text-muted-foreground">To use this change, make again: {redo.map(name).join(", ")}.</span>
      <Button size="sm" variant="secondary" className="self-start" onClick={() => onRedo(redo)}>
        <RefreshCw /> Make these again · {creditsLabel(redoCost(film, redo))}
      </Button>
    </div>
  );
}

// ───────────── step 1: the plan ─────────────

function PlanStage({ film, busy, onApprove }: { film: Film; busy: boolean; onApprove: () => void }) {
  const plan = film.plan!;
  const lookCost = plan.characters.length * estimateCredits("look", film.settings);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">The plan</h2>
        <span className="text-sm text-muted-foreground">
          {plan.shots.length} shots · {planSeconds(plan)} s · the whole film costs about {creditsLabel(wholeFilmCost(film))}
        </span>
        <Button className="ml-auto" disabled={busy || !plan.shots.length} onClick={onApprove}>
          <Check /> Approve & draw the characters and places · {creditsLabel(lookCost)}
        </Button>
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {plan.characters.map((c) => (
          <CharacterCard key={c.id} c={c} />
        ))}
      </div>
      <ol className="flex flex-col gap-2">
        {plan.shots.map((s, i) => (
          <li key={s.id} className="rounded-lg border p-3">
            <ShotText film={film} shot={s} n={i + 1} />
          </li>
        ))}
      </ol>
      <FilmWords film={film} />
    </>
  );
}

/** what the app adds itself: the end screen, the small print; and the narration's language when it isn't English */
function FilmWords({ film }: { film: Film }) {
  const plan = film.plan!;
  const language = planLanguage(plan);
  if (!plan.endCard && !plan.note && language === "English") return null;
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
      {plan.endCard && (
        <p>
          <b className="text-foreground">End screen:</b> “{plan.endCard}”, with your logo and brand colour (from the brand kit).
        </p>
      )}
      {plan.note && (
        <p>
          <b className="text-foreground">Small print:</b> “{plan.note}”, in a corner for the whole video.
        </p>
      )}
      {language !== "English" && (
        <p>
          <b className="text-foreground">Language:</b> {language}
        </p>
      )}
    </div>
  );
}

function CharacterCard({ c }: { c: FilmCharacter }) {
  return (
    <div className="rounded-lg border p-3 text-sm">
      <p className="flex items-center gap-2 font-medium">
        {c.kind === "place" && <MapPin className="size-4 text-primary" />}
        {c.name}
        <Badge variant="outline" className="font-normal">
          {c.kind}
        </Badge>
      </p>
      <p className="mt-1 text-xs text-muted-foreground">{c.look}</p>
      {c.voice && (
        <p className="mt-1 flex items-start gap-1 text-xs">
          <Mic className="mt-0.5 size-3 shrink-0 text-primary" /> {c.voice}
        </p>
      )}
    </div>
  );
}

/** a graphic shot's words and numbers, exactly as the app will animate them */
function GraphicText({ graphic: g }: { graphic: NonNullable<FilmShot["graphic"]> }) {
  const numbers = g.kind === "counter" ? `${g.from ?? "0"} → ${g.to}` : g.kind === "price" ? `${g.from} → ${g.to}` : "";
  return (
    <p className="text-xs">
      <b>Graphic:</b> {numbers && <span className="font-medium">{numbers} </span>}
      {g.words && `“${g.words}”`}
      {g.sub && <span className="text-muted-foreground"> · {g.sub}</span>}
    </p>
  );
}

function ShotText({ film, shot, n, compact }: { film: Film; shot: FilmShot; n: number; compact?: boolean }) {
  const name = (id: string) => film.plan!.characters.find((c) => c.id === id)?.name ?? id;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="font-medium">
        {n}. {shot.title} <span className="font-normal text-muted-foreground">· {shot.seconds} s{shot.place ? ` · ${name(shot.place)}` : ""}</span>
        {isScreenShot(shot) && (
          <Badge variant="outline" className="ml-2 font-normal">
            <Smartphone /> App screen · free
          </Badge>
        )}
        {shot.graphic && (
          <Badge variant="outline" className="ml-2 font-normal">
            <Sparkles /> {GRAPHIC_KINDS[shot.graphic.kind]} graphic · free
          </Badge>
        )}
      </p>
      {isScreenShot(shot) && !compact && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={brandAssetUrl(shot.screen!)} alt="The app screen this shot shows" className="h-28 w-fit rounded border object-contain" />
      )}
      <p className={cn("text-muted-foreground", compact && "line-clamp-3")}>{shot.action}</p>
      {shot.graphic && <GraphicText graphic={shot.graphic} />}
      {shot.onScreen && (
        <p className="text-xs">
          <b>On screen:</b> “{shot.onScreen}”
        </p>
      )}
      {!compact && shot.camera && !isScreenShot(shot) && <p className="text-xs text-muted-foreground">Camera: {shot.camera}</p>}
      {shot.dialogue.map((d, i) => (
        <p key={i} className="text-xs">
          <b>{name(d.speaker)}:</b> “{d.line}”
        </p>
      ))}
      {shot.narration && (
        <p className="text-xs">
          <b>Narrator:</b> <i>{shot.narration}</i>
        </p>
      )}
      {!compact && shot.continuity && <p className="text-xs text-muted-foreground">Keeps from the shot before: {shot.continuity}</p>}
    </div>
  );
}

// ───────────── pictures: the description, then the pictures ─────────────

const SIZES: (readonly [Film["aspect"], string])[] = [
  ["1:1", "Square 1:1 (posts)"],
  ["4:5", "Portrait 4:5 (Instagram)"],
  ["9:16", "Tall 9:16 (stories)"],
  ["16:9", "Wide 16:9 (banners)"],
];

function PicturesPlan({ film, setFilm, busy, onApprove }: { film: Film; setFilm: (f: Film) => void; busy: boolean; onApprove: () => void }) {
  const plan = film.plan!;
  const n = plan.shots.length;
  const cost = n * estimateCredits("frame", film.settings);
  const things = plan.characters.filter((c) => c.kind !== "place");
  const setSize = async (aspect: string) => {
    try {
      setFilm(await filmsApi.update(film.id, { aspect: aspect as Film["aspect"] }));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-48 flex-1 flex-col">
          <h2 className="font-medium">{n === 1 ? "The picture" : `The ${n} pictures`}</h2>
          <span className="text-sm text-muted-foreground">
            {styleOf(film.style).label} · nothing is made until you approve
          </span>
        </div>
        <div className="w-52">
          <Pick label="Size" value={film.aspect} onChange={(v) => void setSize(v)} options={SIZES} disabled={busy} />
        </div>
        <Button disabled={busy || !n} onClick={onApprove}>
          <Check /> Approve & make {n === 1 ? "it" : `all ${n}`} · {creditsLabel(cost)}
        </Button>
      </div>
      <ol className="flex flex-col gap-2">
        {plan.shots.map((s, i) => (
          <li key={s.id} className="rounded-lg border p-3">
            <PictureText shot={s} n={n > 1 ? i + 1 : null} />
          </li>
        ))}
      </ol>
      {things.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            Have a photo of your real product or person? Add it (free) and the {n === 1 ? "picture" : "pictures"} will show it exactly as it is.
          </p>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {things.map((c) => (
              <PhotoCard key={c.id} film={film} c={c} setFilm={setFilm} />
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/** a character or product of a picture set, with the team's own photo of it (used as the reference) */
function PhotoCard({ film, c, setFilm }: { film: Film; c: FilmCharacter; setFilm: (f: Film) => void }) {
  const photo = film.items.find((i) => i.kind === "look" && i.target === c.id && i.chosen && i.status === "done");
  return (
    <div className="flex flex-col gap-2">
      <CharacterCard c={c} />
      <div className="flex items-center gap-2">
        {photo && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={itemUrl(film.id, photo.id)} alt={`Photo of ${c.name}`} className="size-12 rounded-md border object-cover" />
            <Button
              size="xs"
              variant="ghost"
              onClick={async () => {
                try {
                  setFilm(await filmsApi.removeItem(film.id, photo.id));
                } catch (e) {
                  toast.error((e as Error).message);
                }
              }}
            >
              Remove photo
            </Button>
          </>
        )}
        <UploadButton filmId={film.id} target={c.id} setFilm={setFilm} />
      </div>
    </div>
  );
}

function PictureText({ shot, n, compact }: { shot: FilmShot; n: number | null; compact?: boolean }) {
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="font-medium">
        {n ? `${n}. ` : ""}
        {shot.title}
      </p>
      <p className={cn("text-muted-foreground", compact && "line-clamp-3")}>{shot.action}</p>
      {!compact && shot.camera && <p className="text-xs text-muted-foreground">Framing: {shot.camera}</p>}
    </div>
  );
}

// ───────────── steps 2–4: pictures, storyboard, videos ─────────────

function ItemsStage({
  film,
  setFilm,
  kind,
  intro,
  onMake,
  onFix,
  fixing,
  onVideoModel,
  next,
}: {
  film: Film;
  setFilm: (f: Film) => void;
  kind: "look" | "frame" | "clip";
  intro: string;
  /** the videos: switch the video model (e.g. when one is down on kie.ai) */
  onVideoModel?: (model: Film["settings"]["videoModel"]) => void;
  onMake: (targets: string[]) => void;
  /** a film's storyboard and videos: send the checker's problems to the director (the chat) */
  onFix?: (text: string, fix?: FilmVideoFix) => void;
  /** the director is busy with a message */
  fixing?: boolean;
  /** the approve button to the next step (pictures have none: they're done) */
  next?: { label: string; credits: number; go: () => void };
}) {
  const plan = film.plan!;
  const targets = kind === "look" ? plan.characters.map((c) => c.id) : plan.shots.map((s) => s.id);
  const todo = missing(film, kind);
  const busy = film.items.some((i) => i.kind === kind && i.status === "running");
  // a shot showing one of the brand's app screens has no picture or video to make
  const screen = (t: string) => kind !== "look" && isScreenShot(shotOf(film, t));
  const ready = targets.every((t) => screen(t) || isChosen(film, kind, t));
  const cost = (t: string) => (kind === "look" ? estimateCredits("look", film.settings) : estimateCredits(kind, film.settings, shotOf(film, t)));
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-64 flex-1 text-sm text-muted-foreground">{intro}</p>
        {onVideoModel && (
          <Pick
            label="Video model"
            value={film.settings.videoModel}
            onChange={(v) => onVideoModel(v as Film["settings"]["videoModel"])}
            options={VIDEO_MODEL_IDS.map((id) => [id, videoModelLabel(id)] as const)}
            disabled={busy}
          />
        )}
        {todo.length > 0 && !busy && (
          <Button variant={ready ? "outline" : "default"} onClick={() => onMake(todo)}>
            {kind === "clip" ? <Video /> : <ImageIcon />} Make {todo.length} {whatOf(film, kind)} · {creditsLabel(todo.reduce((t, id) => t + cost(id), 0))}
          </Button>
        )}
        {busy && (
          <span className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Making… {kind === "clip" ? "videos take 1–4 minutes" : "about 30 seconds each"}
          </span>
        )}
        {next && (
          <Button disabled={!ready || busy} onClick={next.go}>
            <ArrowRight /> {next.label}
            {next.credits > 0 ? ` · ${creditsLabel(next.credits)}` : ""}
          </Button>
        )}
      </div>
      <div className={cn("grid gap-3", gridOf(film, kind, targets.length))}>
        {targets.map((t, i) =>
          screen(t) ? (
            <div key={t} className="flex flex-col gap-2 rounded-xl border p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={brandAssetUrl(shotOf(film, t).screen!)} alt="" className={cn("w-full rounded-md bg-muted object-contain", BOX[film.aspect])} />
              <p className="text-xs text-muted-foreground">Shows your app screen from the brand kit, slowly zooming: nothing to make.</p>
              <ShotText film={film} shot={shotOf(film, t)} n={i + 1} compact />
            </div>
          ) : (
            <ItemCard key={t} film={film} setFilm={setFilm} kind={kind} target={t} cost={cost(t)} onRedo={() => onMake([t])} onFix={onFix} fixing={fixing}>
              {kind === "look" ? (
                <CharacterCard c={plan.characters.find((c) => c.id === t)!} />
              ) : film.kind === "image" ? (
                <PictureText shot={shotOf(film, t)} n={targets.length > 1 ? i + 1 : null} compact />
              ) : (
                <ShotText film={film} shot={shotOf(film, t)} n={i + 1} compact />
              )}
            </ItemCard>
          ),
        )}
      </div>
    </>
  );
}

/** "Veo 3.1 Lite · 30 credits a clip", "Kling 4.0 Flash · 17 credits a second" */
function videoModelLabel(id: Film["settings"]["videoModel"]) {
  const m = VIDEO_MODELS[id];
  const perClip = "only" in m.seconds;
  return `${m.label} · ${perClip ? m.credits(4) : m.credits(1)} credits a ${perClip ? "clip" : "second"}`;
}

function ItemCard({
  film,
  setFilm,
  kind,
  target,
  cost,
  onRedo,
  onFix,
  fixing,
  children,
}: {
  film: Film;
  setFilm: (f: Film) => void;
  kind: "look" | "frame" | "clip";
  target: string;
  cost: number;
  onRedo: () => void;
  onFix?: (text: string, fix?: FilmVideoFix) => void;
  fixing?: boolean;
  children: React.ReactNode;
}) {
  const item = shownItem(film, kind, target);
  const versions = film.items.filter((i) => i.kind === kind && i.target === target && i.status === "done");
  const at = item ? versions.findIndex((v) => v.id === item.id) : -1;
  const choose = async (v: FilmItem | undefined) => {
    if (!v) return;
    try {
      setFilm(await filmsApi.choose(film.id, v.id));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const frame = kind === "clip" ? film.items.find((i) => i.kind === "frame" && i.target === target && i.chosen && i.status === "done") : undefined;
  const box = cn("w-full rounded-md bg-muted", kind === "look" ? "aspect-video" : BOX[film.aspect]);
  return (
    <div className="flex flex-col gap-2 rounded-xl border p-2">
      {!item ? (
        frame ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={itemUrl(film.id, frame.id)} alt="" className={cn(box, "object-cover opacity-50")} />
        ) : (
          <div className={cn(box, "flex items-center justify-center text-xs text-muted-foreground")}>Not made yet</div>
        )
      ) : item.status === "running" ? (
        <div className={cn(box, "flex flex-col items-center justify-center gap-1 text-xs text-muted-foreground")}>
          <Loader2 className="size-5 animate-spin" /> Making…
        </div>
      ) : item.status === "failed" ? (
        <div className={cn(box, "flex items-center justify-center overflow-auto bg-destructive/10 p-2 text-xs text-destructive")}>{item.error}</div>
      ) : kind === "clip" ? (
        <video src={itemUrl(film.id, item.id)} poster={frame ? itemUrl(film.id, frame.id) : undefined} controls preload="metadata" className={cn(box, "bg-black object-contain")} />
      ) : (
        <a href={itemUrl(film.id, item.id)} target="_blank" rel="noreferrer">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={itemUrl(film.id, item.id)} alt="" className={cn(box, "object-contain")} />
        </a>
      )}
      <div className="flex items-center gap-1">
        {versions.length > 1 && at >= 0 && (
          <span className="flex items-center text-xs text-muted-foreground">
            <Button size="icon-xs" variant="ghost" disabled={at <= 0} onClick={() => void choose(versions[at - 1])} aria-label="Older version">
              <ChevronLeft />
            </Button>
            {at + 1}/{versions.length}
            <Button size="icon-xs" variant="ghost" disabled={at >= versions.length - 1} onClick={() => void choose(versions[at + 1])} aria-label="Newer version">
              <ChevronRight />
            </Button>
          </span>
        )}
        {film.kind === "image" && item?.status === "done" && (
          <Button asChild size="xs" variant="outline">
            <a href={itemUrl(film.id, item.id)} download={`${fileName(film.title)}-${target}.${item.mime === "image/png" ? "png" : "jpg"}`}>
              <Download /> Download
            </a>
          </Button>
        )}
        <Button size="xs" variant="outline" className="ml-auto" disabled={item?.status === "running" || (kind === "clip" && !frame)} onClick={onRedo}>
          <RefreshCw /> {item ? "Redo" : "Make"} · {cost > 0 ? creditsLabel(cost) : "free"}
        </Button>
      </div>
      {/* a graphic shot's words are drawn by the app, exactly as planned: nothing for the checker to compare */}
      {onFix && item?.status === "done" && item.model !== "graphic" && <CheckPanel film={film} item={item} setFilm={setFilm} onFix={onFix} fixing={!!fixing} />}
      {onFix && kind === "clip" && hasProblem(frame) && (
        <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> This shot’s storyboard picture has a problem the checker found (go back to the Storyboard step to see it). A video made from it usually keeps it.
        </p>
      )}
      {children}
    </div>
  );
}

/** what the checker found on a storyboard picture or video: looks right, or the problems with Fix it / Ignore */
function CheckPanel({
  film,
  item,
  setFilm,
  onFix,
  fixing,
}: {
  film: Film;
  item: FilmItem;
  setFilm: (f: Film) => void;
  onFix: (text: string, fix?: FilmVideoFix) => void;
  fixing: boolean;
}) {
  const c = item.check;
  const act = async (call: () => Promise<Film>) => {
    try {
      setFilm(await call());
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  if (!c || c.status === "skipped")
    return (
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1">{c?.note ? `Not checked: ${c.note}` : "Not checked against its shot yet."}</span>
        <Button size="xs" variant="ghost" onClick={() => void act(() => filmsApi.check(film.id, item.id))} title="An AI looks at it and compares it with the shot (no kie.ai credits)">
          <ScanSearch /> Check
        </Button>
      </div>
    );
  if (c.status === "running")
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" /> Checking it against the shot…
      </p>
    );
  const again = item.basedOn ? " Made again automatically: the first version had a problem." : "";
  if (c.status === "passed")
    return (
      <p className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400">
        <CircleCheck className="size-3.5 shrink-0" /> Checked: looks right.{again}
      </p>
    );
  if (c.ignored) return <p className="text-xs text-muted-foreground">The checker’s warning was ignored.</p>;
  return (
    <div className="flex flex-col gap-1.5 rounded-md bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-200">
      <p className="flex items-center gap-1.5 font-medium">
        <TriangleAlert className="size-3.5 shrink-0" /> The checker found {c.issues.length === 1 ? "a problem" : `${c.issues.length} problems`}
        {item.basedOn ? " (already the second try)" : ""}
      </p>
      <ul className="list-disc space-y-0.5 pl-4">
        {c.issues.map((i) => (
          <li key={i.check}>
            <b>{CHECKS[i.check]}:</b> {i.note}
          </li>
        ))}
      </ul>
      {c.note && <p className="opacity-80">{c.note}</p>}
      <div className="flex flex-wrap gap-1">
        <Button size="xs" variant="secondary" disabled={fixing} onClick={() => onFix(fixMessage(film, item), item.kind === "clip" ? { kind: "clip", target: item.target } : undefined)} title="Sends these problems to the director, who changes the shot and offers to make it again">
          <WandSparkles /> Fix it
        </Button>
        <Button size="xs" variant="ghost" onClick={() => void act(() => filmsApi.ignoreCheck(film.id, item.id))} title="The checker is wrong: stop showing this">
          Ignore
        </Button>
      </div>
    </div>
  );
}

// ───────────── step 5: the film ─────────────

function FinalStage({
  film,
  brand,
  onBrand,
  save,
  exporting,
  onVoices,
  onExport,
}: {
  film: Film;
  brand: BrandKit | null;
  onBrand: () => void;
  save: (patch: Parameters<typeof filmsApi.update>[1]) => Promise<void>;
  exporting: boolean;
  onVoices: (targets: string[]) => void;
  onExport: () => void;
}) {
  const plan = film.plan!;
  const narrated = plan.shots.filter((s) => s.narration.trim());
  const todo = missing(film, "voice");
  const local = film.settings.voiceEngine === "local";
  const voiceCost = todo.reduce((t, id) => t + estimateCredits("voice", film.settings, shotOf(film, id)), 0);
  const src = film.exported ? `${exportUrl(film.id)}?v=${encodeURIComponent(film.exported.at)}` : null;
  // nothing to hear: no voice-over, nobody speaking on screen, no clip sound kept and no music
  const silent =
    !narrated.length && !plan.shots.some((s) => s.dialogue.length > 0 || (film.settings.clipSound && isFilmedShot(s))) && !(brand && filmMusic(brand, film.settings.music));
  return (
    <>
      {silent && (
        <p className="flex items-start gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-200">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <span>
            This video will have no sound: it has no voice-over and no music. Ask the director for a voice-over in the chat (the app’s own voice is free), or add music to the brand kit.
          </span>
        </p>
      )}
      {narrated.length > 0 && (
        <div className="flex flex-wrap items-end gap-2 rounded-lg border p-3">
          <p className="flex min-w-56 flex-1 items-center gap-2 text-sm text-muted-foreground">
            <Mic className="size-4 text-primary" /> The narrator reads {narrated.length} {narrated.length === 1 ? "line" : "lines"}. The app’s own voice is free; ElevenLabs sounds more natural for a few credits.
          </p>
          <Pick
            label="Narrator"
            value={film.settings.voiceEngine}
            onChange={(v) => void save({ settings: { voiceEngine: v as "local" | "elevenlabs", voice: v === "local" ? "af_heart" : "Sarah" } })}
            options={[
              ["local", "App voice (free)"],
              ["elevenlabs", "ElevenLabs"],
            ]}
          />
          <Pick label="Voice" value={film.settings.voice} onChange={(v) => void save({ settings: { voice: v } })} options={local ? VOICES.map((v) => [v.id, `${v.name} (${v.accent} ${v.gender})`]) : ELEVENLABS_VOICES.map((v) => [v, v])} />
          <Button variant="outline" disabled={exporting} onClick={() => onVoices(narrated.map((s) => s.id))}>
            <RefreshCw /> {todo.length ? "Make the narration" : "Read it again"} · {local ? "free" : creditsLabel(todo.length ? voiceCost : narrated.reduce((t, s) => t + estimateCredits("voice", film.settings, s), 0))}
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-end gap-2 rounded-lg border p-3">
        <p className="flex min-w-56 flex-1 items-center gap-2 text-sm text-muted-foreground">
          <Music className="size-4 text-primary" />
          {brand?.music.length
            ? `Music plays quietly under the video: ${filmMusic(brand, film.settings.music)?.name ?? "none"}.`
            : "No music yet: add tracks your team may use to the brand kit, and they play quietly under the video."}
        </p>
        {brand?.music.length ? (
          <Pick
            label="Music"
            value={film.settings.music}
            onChange={(v) => void save({ settings: { music: v } })}
            options={[["auto", `Brand kit’s first (${brand.music[0].name})`], ["none", "No music"], ...brand.music.map((t) => [t.id, t.name] as const)]}
            disabled={exporting}
          />
        ) : (
          <Button variant="outline" onClick={onBrand}>
            <Palette /> Add music
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={onExport} disabled={exporting}>
          {exporting ? <Loader2 className="animate-spin" /> : <Clapperboard />} {film.exported ? "Put it together again" : "Put the film together"} (free)
        </Button>
        {src && (
          <Button asChild variant="outline">
            <a href={exportUrl(film.id, true)}>
              <Download /> Download MP4 ({(film.exported!.bytes / 1e6).toFixed(1)} MB)
            </a>
          </Button>
        )}
      </div>
      {src ? (
        <video key={src} src={src} controls className={cn("rounded-lg bg-black", film.aspect === "9:16" ? "max-h-[70vh] self-center" : "w-full")} />
      ) : (
        <p className="text-sm text-muted-foreground">{exporting ? "Putting your film together…" : "Press “Put the film together” to join the videos into one MP4."}</p>
      )}
    </>
  );
}

/** a real photo of a product, person or place instead of an AI picture (free) */
function UploadButton({ filmId, target, setFilm }: { filmId: string; target: string; setFilm: (f: Film) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => input.current?.click()} title="A real photo of the product, person or place (free)">
        {busy ? <Loader2 className="animate-spin" /> : <Upload />} Upload photo
      </Button>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setBusy(true);
          try {
            setFilm(await filmsApi.upload(filmId, target, file));
          } catch (err) {
            toast.error((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      />
    </>
  );
}
