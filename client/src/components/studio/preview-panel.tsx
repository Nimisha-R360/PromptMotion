import { useEffect, useRef, useState } from "react";
import { ArrowRight, Clapperboard, Film, SunDim, Loader2, Sparkles, Upload, Clock, Monitor, Tablet, Smartphone, RotateCw, GraduationCap, Lightbulb, Rocket, ChartColumn, Pencil, Mic, FileText, Plus, X, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import type { Registry } from "@/lib/api";
import type { Theme } from "@backend/runtime/themes";
import type { Studio } from "@/hooks/use-studio";
import { MOODS, type Mood, type ProjectSummary } from "@backend/lib/types";
import {
  AUDIENCES,
  LANGUAGES,
  SLIDE_COUNTS,
  TEMPLATES,
  getTemplate,
  hasStartOptions,
  startOptionsLabel,
  type Audience,
  type Language,
  type StartOptions,
  type TemplateId,
} from "@backend/lib/start-options";
import { DeviceFrame, type Device } from "./device-frame";
import { TextEditorDialog, type TextTarget } from "./text-editor";
import { voiceState } from "./voice-panel";
import { Storyboard } from "./storyboard";
import { Timeline, type PlayerTiming } from "./timeline";
import type { PanelId } from "./tool-rail";

export function PreviewPanel({
  studio,
  registry,
  recent,
  onOpenPanel,
  startTools,
  startSwitch,
}: {
  studio: Studio;
  registry: Registry | null;
  recent: ProjectSummary[];
  onOpenPanel: (panel: PanelId) => void;
  /** shown at the right of the start screen's title row (model status, ⋯ menu) */
  startTools?: React.ReactNode;
  /** shown above the start screen's title: Slides · Image · Video (Image and Video have their own start screen) */
  startSwitch?: React.ReactNode;
}) {
  const { project, busy, previewIndex, scope } = studio;
  // app view: preview the same HTML at a tablet / mobile viewport (hooks must run before the early return)
  const [device, setDevice] = useState<Device>("desktop");
  const [landscape, setLandscape] = useState(false);
  // output format: timed video player, or a scrolling animated web page built from the same designs
  const [format, setFormat] = useState<"video" | "web">("video");
  // click-to-edit: the preview iframe reports which text was clicked (see runtime/index.ts, enableTextEditing)
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [editing, setEditing] = useState<{ index: number; target: TextTarget; key: number } | null>(null);
  const isBusy = !!busy;
  // ambient mode: a soft glow in the video's colours behind the player, following its scene and play state
  const [ambientOn, setAmbientOn] = useState(() => {
    try {
      return localStorage.getItem(AMBIENT_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const toggleAmbient = () =>
    setAmbientOn((on) => {
      try {
        localStorage.setItem(AMBIENT_KEY, on ? "0" : "1");
      } catch {
        /* per-viewer convenience only */
      }
      return !on;
    });
  const [playback, setPlayback] = useState({ scene: 0, playing: false });
  // the player's scene times (pm:ready), so the timeline matches what really plays
  const timingKey = project ? `${project.updatedAt}|${project.theme}|${project.voiceover.on}` : "";
  const timingKeyRef = useRef(timingKey);
  useEffect(() => {
    timingKeyRef.current = timingKey;
  }, [timingKey]);
  const [timing, setTiming] = useState<PlayerTiming | null>(null);
  useEffect(() => {
    const onReady = (e: MessageEvent) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return;
      const d = e.data as { type?: unknown; total?: unknown; scenes?: unknown } | null;
      if (d?.type !== "pm:ready" || typeof d.total !== "number" || !Array.isArray(d.scenes)) return;
      const scenes = (d.scenes as { start?: unknown; end?: unknown }[]).filter((x) => typeof x?.start === "number" && typeof x?.end === "number") as PlayerTiming["scenes"];
      setTiming({ key: timingKeyRef.current, total: d.total, scenes });
    };
    window.addEventListener("message", onReady);
    return () => window.removeEventListener("message", onReady);
  }, []);
  useEffect(() => {
    const onTime = (e: MessageEvent) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return;
      const d = e.data as { type?: unknown; scene?: unknown; playing?: unknown } | null;
      if (d?.type !== "pm:time") return;
      const scene = typeof d.scene === "number" ? d.scene : 0;
      const playing = d.playing === true;
      setPlayback((p) => (p.scene === scene && p.playing === playing ? p : { scene, playing }));
    };
    window.addEventListener("message", onTime);
    return () => window.removeEventListener("message", onTime);
  }, []);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || e.source !== frame.contentWindow) return; // only our own preview
      const d = e.data as { type?: unknown; slide?: unknown; field?: unknown; i?: unknown } | null;
      if (d?.type !== "pm:editText" || typeof d.slide !== "number") return;
      if (isBusy) {
        toast.info("The AI is working: edit the text when it's done.");
        return;
      }
      frame.contentWindow?.postMessage({ type: "pm:pause" }, "*");
      setEditing({ index: d.slide, target: { field: typeof d.field === "string" ? d.field : undefined, i: typeof d.i === "number" ? d.i : undefined }, key: Date.now() });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [isBusy]);
  if (!project) return <Landing studio={studio} recent={recent} tools={startTools} switcher={startSwitch} />;

  const openEditor = (index: number) => {
    frameRef.current?.contentWindow?.postMessage({ type: "pm:pause" }, "*");
    setEditing({ index, target: {}, key: Date.now() });
  };
  const editingSpec = editing ? project.slides[editing.index]?.spec : null;

  const slide = project.slides[previewIndex];
  const designed = project.slides.filter((s) => s.spec).length;
  const canPreview = scope === "all" || format === "web" ? designed > 0 : !!slide?.spec;
  const src = canPreview
    ? `/api/projects/${project.id}/preview?scope=${scope}&index=${previewIndex}&format=${format}&edit=1&controls=0&v=${encodeURIComponent(project.updatedAt + project.theme)}`
    : null;
  const busyHere = busy && (busy.kind !== "slide" || busy.index === previewIndex || scope === "all");
  const theme = registry?.themes.find((t) => t.id === project.theme);
  // one control for what the player shows: this slide, the whole video, or the web page
  const view = format === "web" ? "web" : scope;
  const setView = (v: string) => {
    if (v === "web") return setFormat("web");
    setFormat("video");
    studio.setScope(v as "slide" | "all");
  };
  const showSlideActions = !!slide?.spec && view === "slide";

  return (
    <div className="@container/preview flex h-full min-h-0 flex-col">
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
        <Tabs value={view} onValueChange={setView}>
          <TabsList className="h-8" aria-label="What to preview">
            <TabsTrigger value="slide" className="px-3 text-xs">
              Slide {previewIndex + 1}
            </TabsTrigger>
            <TabsTrigger value="all" className="px-3 text-xs" disabled={!designed}>
              Full video
            </TabsTrigger>
            <TabsTrigger value="web" className="px-3 text-xs" disabled={!designed} title="The same slides as a scrolling web page, animated on scroll">
              Web page
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            className={cn("size-8", ambientOn && "text-primary")}
            onClick={toggleAmbient}
            aria-pressed={ambientOn}
            aria-label={ambientOn ? "Turn ambient mode off" : "Turn ambient mode on"}
            title={ambientOn ? "Ambient mode: on" : "Ambient mode: off"}
          >
            <SunDim className="size-4" />
          </Button>
          {device !== "desktop" && (
            <Button variant="ghost" size="icon" className="size-8" onClick={() => setLandscape((l) => !l)} aria-label={landscape ? "Rotate to portrait" : "Rotate to landscape"} title={landscape ? "Portrait" : "Landscape"}>
              <RotateCw className={cn("size-3.5 transition-transform", landscape && "rotate-90")} />
            </Button>
          )}
          <Tabs value={device} onValueChange={(v) => setDevice(v as Device)}>
            <TabsList className="h-8" aria-label="Preview device">
              <TabsTrigger value="desktop" className="px-2" aria-label="Desktop" title="Desktop (16:9)">
                <Monitor className="size-4" />
              </TabsTrigger>
              <TabsTrigger value="tablet" className="px-2" aria-label="Tablet" title="Tablet app view">
                <Tablet className="size-4" />
              </TabsTrigger>
              <TabsTrigger value="mobile" className="px-2" aria-label="Mobile" title="Mobile app view">
                <Smartphone className="size-4" />
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </div>

      {/* player, and the slide's quick actions under it */}
      <div className="pm-grid-bg relative isolate flex min-w-0 min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-hidden p-2 @2xl/preview:p-4 @5xl/preview:p-6">
        {ambientOn && src && <AmbientGlow theme={theme} playing={playback.playing} />}
        {(() => {
          const screen = (
            <>
              {src ? (
                <iframe
                  ref={frameRef}
                  key={`${src}|${device}|${landscape}`}
                  src={src}
                  title={`Video preview (${device})`}
                  className="absolute inset-0 size-full"
                  sandbox="allow-scripts allow-popups"
                  allow="fullscreen; autoplay"
                />
              ) : (
                <EmptyPlayer stage={project.stage} index={previewIndex} busy={!!busy} />
              )}
              {busyHere && busy && <BusyOverlay status={busy.status} tokens={busy.tokens} startedAt={busy.startedAt} onCancel={studio.cancel} dim={!!src} />}
            </>
          );
          return device === "desktop" ? (
            <div className="relative aspect-video w-full max-w-[min(100%,calc((100dvh-330px)*16/9))] overflow-hidden rounded-xl border bg-black shadow-2xl shadow-black/50">{screen}</div>
          ) : (
            <DeviceFrame device={device} landscape={landscape}>
              {screen}
            </DeviceFrame>
          );
        })()}
        {showSlideActions && slide.spec && (
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <Button size="sm" variant="outline" className="h-8 bg-background/60 text-xs" onClick={() => openEditor(previewIndex)} disabled={isBusy} title="Or click any text in the preview">
              <Pencil /> Edit text
            </Button>
            {(() => {
              const vs = voiceState(slide.spec, project.voiceover);
              const label = !project.voiceover.on
                ? "off"
                : vs === "ready"
                  ? `${slide.spec.voice!.duration.toFixed(0)}s`
                  : vs === "fallback"
                    ? `${slide.spec.voice!.duration.toFixed(0)}s · free voice`
                    : vs === "stale"
                      ? "out of date"
                      : "not recorded";
              return (
                <Button size="sm" variant="outline" className={cn("h-8 bg-background/60 text-xs", project.voiceover.on && vs !== "ready" && "border-amber-500/50")} onClick={() => onOpenPanel("voice")} title="Voiceover and captions">
                  <Mic /> Voiceover <span className="text-muted-foreground">{label}</span>
                </Button>
              );
            })()}
            <Button size="sm" variant="outline" className="h-8 bg-background/60 text-xs" onClick={() => onOpenPanel("slide")} title="Style and animations of this slide">
              <Sparkles /> Animations
            </Button>
            <span className="flex items-center gap-1 px-2 text-xs text-muted-foreground" title="How long the slide plays">
              <Clock className="size-3.5" /> {slide.spec.duration}s
            </span>
          </div>
        )}
      </div>

      {/* Flow-style timeline under the player */}
      <div className="flex min-w-0 items-start border-t bg-background px-2 pt-3 @2xl/preview:px-4" aria-label="Timeline">
        {designed > 0 ? (
          <Timeline
            project={project}
            theme={theme}
            registry={registry}
            frameRef={frameRef}
            timing={timing}
            timingKey={timingKey}
            view={view}
            previewIndex={previewIndex}
            busy={isBusy}
            playing={playback.playing}
            onSelect={(i) => {
              studio.setPreviewIndex(i);
              setView("slide");
            }}
            onShowAll={() => setView("all")}
            onDuration={studio.setSlideDuration}
            onEdit={studio.editTimeline}
            canUndo={studio.canUndo}
            canRedo={studio.canRedo}
            onUndo={studio.undo}
            onRedo={studio.redo}
            onAdd={studio.addSlide}
            onAddShot={studio.addAiShot}
            generating={busy?.kind === "slide" ? (busy.index ?? null) : null}
          />
        ) : (
          <p className="flex-1 pb-3 text-xs text-muted-foreground">The timeline appears once a slide is designed.</p>
        )}
      </div>

      {editing && editingSpec && (
        <TextEditorDialog
          key={editing.key}
          spec={editingSpec}
          slideNumber={editing.index + 1}
          target={editing.target}
          onSave={(text) => studio.editSlideText(editing.index, text)}
          onClose={() => {
            setEditing(null);
            // resume the paused preview (after a save it reloads and plays anyway)
            frameRef.current?.contentWindow?.postMessage({ type: "pm:play" }, "*");
          }}
        />
      )}
    </div>
  );
}

const AMBIENT_KEY = "pm:ambient";
/** where the colour pools sit: the same for every slide, so the light stays steady when the video changes slide */
const AMBIENT_SPOT = ["12% 30%", "88% 70%", "50% 50%"] as const;

/** Ambient mode: blurred pools of the theme's colours spilling out around the player, brighter while the video plays. */
function AmbientGlow({ theme, playing }: { theme?: Theme; playing: boolean }) {
  const [a, b, c] = AMBIENT_SPOT;
  const colors = theme ? [theme.accent, theme.accent2, theme.bg2] : ["var(--primary)", "var(--primary)", "var(--muted)"];
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
      {/* one layer for the whole video (not re-created per slide): it fades in once and never blinks on a slide change */}
      <div className={cn("pm-ambient-in absolute inset-0 transition-opacity duration-1000", playing ? "opacity-100" : "opacity-75")}>
        <div
          className="pm-ambient absolute inset-0 blur-[70px]"
          style={{
            background: [
              `radial-gradient(30% 45% at ${a}, color-mix(in oklab, ${colors[0]} 85%, transparent), transparent 70%)`,
              `radial-gradient(30% 45% at ${b}, color-mix(in oklab, ${colors[1]} 80%, transparent), transparent 70%)`,
              `radial-gradient(62% 72% at ${c}, color-mix(in oklab, ${colors[2]} 70%, ${colors[0]} 30%), transparent 72%)`,
            ].join(", "),
            // the light drifts only while the video plays
            animationPlayState: playing ? "running" : "paused",
          }}
        />
      </div>
    </div>
  );
}

function EmptyPlayer({ stage, index, busy }: { stage: string; index: number; busy: boolean }) {
  const text =
    stage === "outline" || stage === "outline_review"
      ? "Approve the outline in the chat to start designing slide 1."
      : busy
        ? ""
        : `Slide ${index + 1} hasn't been designed yet.`;
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-gradient-to-br from-primary/10 via-transparent to-cyan-500/5 p-6 text-center">
      <Clapperboard className="size-10 text-muted-foreground/60" />
      {text && <p className="max-w-sm text-sm text-muted-foreground">{text}</p>}
    </div>
  );
}

function BusyOverlay({ status, tokens, startedAt, onCancel, dim }: { status: string; tokens: number; startedAt: number; onCancel: () => void; dim: boolean }) {
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const secs = Math.max(0, Math.round((now - startedAt) / 1000));
  return (
    <div className={cn("absolute inset-0 flex items-center justify-center p-6", dim ? "bg-black/60 backdrop-blur-[2px]" : "bg-black/30")} role="status" aria-live="polite">
      <div className="pm-shimmer flex w-full max-w-sm flex-col items-center gap-3 rounded-xl border bg-card/90 p-5 text-center shadow-xl">
        <Loader2 className="size-6 animate-spin text-primary" />
        <p className="text-sm font-medium">{status}</p>
        <p className="text-xs text-muted-foreground tabular-nums">
          {tokens > 0 ? `${tokens} tokens from the local model · ` : "Waiting for the local model · "}
          {secs}s
        </p>
        <Button variant="ghost" size="sm" onClick={onCancel} className="h-7 text-xs">
          Stop waiting
        </Button>
      </div>
    </div>
  );
}

// the examples are for the marketing team: launches, offers, social posts and campaign results
type ExampleCategory = "Launches" | "Offers" | "Social" | "Results";
const EXAMPLE_CATEGORIES: ExampleCategory[] = ["Launches", "Offers", "Social", "Results"];
const EXAMPLES: { category: ExampleCategory; text: string; options: StartOptions }[] = [
  {
    category: "Launches",
    text: "Launch video for 'Nimbus', an AI note-taking app: the problem, 3 key features, pricing from $8/month, call to action.",
    options: { template: "launch" },
  },
  {
    category: "Launches",
    text: "Our new mobile app is live: what's new, 3 screens to show, where to download it, and the launch-week offer.",
    options: { template: "launch", audience: "Customers" },
  },
  {
    category: "Launches",
    text: "Introduce our new premium plan to current customers: what they get, the price, and how to upgrade in 2 steps.",
    options: { template: "launch", audience: "Customers" },
  },
  { category: "Offers", text: "Black Friday sale: 40% off all plans until Sunday, 3 reasons to upgrade now, code BF40.", options: { template: "reel", mood: "bold" } },
  {
    category: "Offers",
    text: "Festive offer: double reward points on every purchase this weekend, how to redeem them, ends Sunday night.",
    options: { template: "reel", audience: "Customers", mood: "energetic" },
  },
  { category: "Offers", text: "Refer a friend: you both get $10 off, 3 simple steps, share your link today.", options: { template: "reel", audience: "Customers" } },
  { category: "Social", text: "3 quick tips to get more from our app, ending with 'Follow for more'.", options: { template: "reel" } },
  {
    category: "Social",
    text: "Customer story: how a small café brought back 30% more repeat customers with our app, with a quote from the owner.",
    options: { template: "explainer", audience: "General public" },
  },
  {
    category: "Social",
    text: "Invite to our product webinar on 12 March: the topic, 3 speakers, what you will learn, and how to register.",
    options: { template: "launch", audience: "Professionals" },
  },
  {
    category: "Results",
    text: "Festive campaign results for the leadership team: reach 1.2M, clicks up 45%, cost per lead down 18%, what we do next.",
    options: { template: "report", audience: "Professionals" },
  },
  {
    category: "Results",
    text: "Monthly social media report: followers +8,400, top 3 posts, engagement rate 4.6%, plan for next month.",
    options: { template: "report", audience: "Professionals" },
  },
  {
    category: "Results",
    text: "Marketing plan for next quarter: goals, 3 campaigns, budget split by channel, and how we will measure success.",
    options: { template: "report", audience: "Professionals" },
  },
];

const TEMPLATE_ICON: Record<TemplateId, LucideIcon> = { lesson: GraduationCap, explainer: Lightbulb, launch: Rocket, reel: Smartphone, report: ChartColumn };

/** Template defaults (audience, length, mood) first, then explicit choices. */
function withTemplate(id: TemplateId | undefined, extra: StartOptions = {}): StartOptions {
  const t = getTemplate(id);
  return { ...(t ? { template: t.id, audience: t.audience, slides: t.slides, mood: t.mood } : {}), ...extra };
}

const AUTO = "auto";
function OptionSelect({
  label,
  value,
  items,
  autoLabel = "Auto",
  onChange,
  disabled,
}: {
  label: string;
  value: string | undefined;
  items: { value: string; label: string }[];
  autoLabel?: string;
  onChange: (value: string | undefined) => void;
  disabled?: boolean;
}) {
  const shown = items.find((i) => i.value === value)?.label ?? autoLabel;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <Select value={value ?? AUTO} onValueChange={(v) => onChange(v === AUTO ? undefined : v)} disabled={disabled}>
        <SelectTrigger size="sm" className="h-8 w-full text-[13px]" aria-label={label}>
          {/* explicit text: always shows the current choice, even before the list has been opened */}
          <SelectValue>{shown}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={AUTO} className="text-xs">
            {autoLabel}
          </SelectItem>
          {items.map((i) => (
            <SelectItem key={i.value} value={i.value} className="text-xs">
              {i.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Landing({ studio, recent, tools, switcher }: { studio: Studio; recent: ProjectSummary[]; tools?: React.ReactNode; switcher?: React.ReactNode }) {
  const [prompt, setPrompt] = useState("");
  const [opts, setOpts] = useState<StartOptions>({});
  const [category, setCategory] = useState<ExampleCategory>("Launches");
  const [drag, setDrag] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // slides / images wait here until the user presses the button (nothing uploads or runs on drop)
  const [files, setFiles] = useState<File[]>([]);
  const addFiles = (list: File[]) => {
    if (!list.length) return;
    setFiles((cur) => {
      const key = (f: File) => `${f.name}:${f.size}`;
      const have = new Set(cur.map(key));
      return [...cur, ...list.filter((f) => !have.has(key(f)))].slice(0, 20);
    });
    requestAnimationFrame(() => document.getElementById("landing-prompt")?.focus());
  };
  const busy = !!studio.busy;
  const template = getTemplate(opts.template);
  const submit = () => {
    if (busy) return;
    // with files: animate them, the text (optional) says what the video should say or show
    if (files.length) {
      studio.upload(files, prompt.trim() || undefined);
      setFiles([]);
      return;
    }
    if (prompt.trim().length >= 3) studio.start(prompt.trim(), hasStartOptions(opts) ? opts : undefined);
  };
  const canSubmit = !busy && (files.length > 0 || prompt.trim().length >= 3);
  // picking a template fills in its audience / length / mood; picking it again clears them (the language stays)
  const pickTemplate = (id: TemplateId) => setOpts((o) => (o.template === id ? { language: o.language } : withTemplate(id, { language: o.language })));
  const set = (patch: StartOptions) => setOpts((o) => ({ ...o, ...patch }));

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-8 px-4 py-8 sm:px-8 sm:py-10">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex min-w-0 flex-col items-start gap-4">
            {switcher}
            <div>
              <h1 className="text-[28px] leading-tight font-medium">New video</h1>
              <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
                Describe it or drop in your slides. The director plans the story and designs each slide, you approve or redesign every one, and it exports as one HTML file.
              </p>
            </div>
          </div>
          {tools}
        </div>

        <div className="grid gap-6 md:grid-cols-5">
          <div className="flex flex-col gap-4 rounded-2xl border bg-card p-5 sm:p-6 md:col-span-3">
            <label htmlFor="landing-prompt" className="text-[15px] font-medium">
              Describe your video
            </label>
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-2" role="group" aria-label="Start from a template (optional)">
                {TEMPLATES.map((t) => {
                  const Icon = TEMPLATE_ICON[t.id];
                  const on = opts.template === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={on}
                      title={t.description}
                      onClick={() => pickTemplate(t.id)}
                      disabled={busy}
                      className={cn(
                        "flex h-8 items-center gap-2 rounded-lg border px-3 text-[13px] transition-[color,background-color,border-color,transform] duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:scale-[0.98] disabled:opacity-60",
                        on ? "border-primary/50 bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      <Icon className={cn("size-4", on && "text-primary")} /> {t.name}
                    </button>
                  );
                })}
              </div>
              <span className="text-xs text-muted-foreground">
                {template ? `${template.name}: ${template.description.toLowerCase()}. Change any option below.` : "Pick a template to fill in good defaults, or just describe your video."}
              </span>
            </div>
            <Textarea
              id="landing-prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
              }}
              placeholder={
                files.length
                  ? `Optional: what should the video say or show with ${files.length > 1 ? "these files" : "this file"}?`
                  : (template?.placeholder ?? "Describe the video: topic, audience, number of slides, key facts…")
              }
              className="min-h-28 resize-none text-sm md:flex-1"
              disabled={busy}
            />
            <div className="grid grid-cols-2 gap-3">
              <OptionSelect
                label="Audience"
                value={opts.audience}
                items={AUDIENCES.map((a) => ({ value: a, label: a }))}
                onChange={(v) => set({ audience: v as Audience | undefined })}
                disabled={busy}
              />
              <OptionSelect
                label="Length"
                value={opts.slides?.toString()}
                items={SLIDE_COUNTS.map((n) => ({ value: String(n), label: `${n} slides` }))}
                onChange={(v) => set({ slides: v ? Number(v) : undefined })}
                disabled={busy}
              />
              <OptionSelect label="Mood" value={opts.mood} items={MOODS.map((m) => ({ value: m, label: capitalize(m) }))} onChange={(v) => set({ mood: v as Mood | undefined })} disabled={busy} />
              <OptionSelect
                label="Language"
                value={opts.language}
                autoLabel="English"
                items={LANGUAGES.filter((l) => l !== "English").map((l) => ({ value: l, label: l }))}
                onChange={(v) => set({ language: v as Language | undefined })}
                disabled={busy}
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 text-xs leading-snug text-muted-foreground" title={hasStartOptions(opts) ? startOptionsLabel(opts) : undefined}>
                {hasStartOptions(opts) ? startOptionsLabel(opts) : "Ctrl/⌘ + Enter"}
              </span>
              <Button size="lg" className="px-4" onClick={submit} disabled={!canSubmit} title="Ctrl/⌘ + Enter">
                {busy ? <Loader2 className="animate-spin" /> : files.length ? <Upload /> : null} {files.length ? `Animate my file${files.length > 1 ? "s" : ""}` : "Plan my video"}
                {!busy && !files.length && <ArrowRight />}
              </Button>
            </div>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              if (!busy) addFiles(Array.from(e.dataTransfer.files));
            }}
            className={cn("flex min-h-48 flex-col rounded-2xl border border-dashed bg-card transition-colors md:col-span-2", drag && "border-primary", busy && "opacity-60")}
          >
            {files.length ? (
              <AttachedFiles files={files} onRemove={(f) => setFiles((cur) => cur.filter((x) => x !== f))} onAdd={() => fileRef.current?.click()} onClear={() => setFiles([])} disabled={busy} />
            ) : (
              // live storyboard: sketches the video as the prompt and options change; files can still be dropped here
              <Storyboard prompt={prompt} opts={opts} dragging={drag} disabled={busy} onUpload={() => fileRef.current?.click()} />
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            accept=".pptx,.pdf,.md,.markdown,.txt,.png,.jpg,.jpeg,.webp,.gif,.svg"
            onChange={(e) => {
              addFiles(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">Try an example</span>
            <div className="flex gap-1" role="group" aria-label="Example category">
              {EXAMPLE_CATEGORIES.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-pressed={category === c}
                  onClick={() => setCategory(c)}
                  className={cn(
                    "h-7 rounded-md px-2.5 text-xs transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    category === c ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {EXAMPLES.filter((ex) => ex.category === category).map((ex) => {
              const t = getTemplate(ex.options.template);
              const Icon = t ? TEMPLATE_ICON[t.id] : Sparkles;
              return (
                <button
                  key={ex.text}
                  onClick={() => {
                    setPrompt(ex.text);
                    setOpts((o) => withTemplate(ex.options.template, { language: o.language, ...ex.options }));
                  }}
                  disabled={busy}
                  className="flex flex-col gap-2 rounded-xl border bg-card p-4 text-left text-[13px] leading-5 text-muted-foreground transition-colors duration-150 hover:border-foreground/20 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
                >
                  {t && (
                    <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      <Icon className="size-4 text-muted-foreground" /> {t.name}
                    </span>
                  )}
                  {ex.text}
                </button>
              );
            })}
          </div>
        </div>

        {recent.length > 0 && (
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium">Recent projects</span>
            <ul className="grid gap-3 sm:grid-cols-2">
              {recent.slice(0, 6).map((p) => (
                <li key={p.id}>
                  <button
                    onClick={() => studio.openProject(p.id)}
                    className="flex w-full items-center gap-3 rounded-xl border bg-card p-4 text-left transition-colors duration-150 hover:border-foreground/20 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <Film className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{p.title}</span>
                      <span className="text-[13px] text-muted-foreground">
                        {p.mode === "upload" ? "Uploaded" : "Prompt"} · <span className="font-mono text-xs tabular-nums">{p.approvedCount}/{p.slideCount}</span> approved
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </ScrollArea>
  );
}

/** Files picked on the start screen, waiting for the user to press "Animate my files". */
function AttachedFiles({ files, onRemove, onAdd, onClear, disabled }: { files: File[]; onRemove: (f: File) => void; onAdd: () => void; onClear: () => void; disabled: boolean }) {
  return (
    <div className="flex flex-1 flex-col gap-2 p-3">
      <div className="flex items-center gap-2 text-xs">
        <Upload className="size-3.5 text-primary" />
        <span className="font-medium">
          {files.length} file{files.length > 1 ? "s" : ""} ready
        </span>
        <button type="button" onClick={onClear} disabled={disabled} className="ml-auto text-muted-foreground hover:text-foreground focus-visible:underline focus-visible:outline-none">
          Clear
        </button>
      </div>
      <ul className="grid max-h-56 grid-cols-3 gap-2 overflow-y-auto">
        {files.map((f) => (
          <li key={`${f.name}:${f.size}`} className="group relative aspect-square overflow-hidden rounded-lg border bg-muted" title={f.name}>
            {f.type.startsWith("image/") ? (
              <ImageThumb file={f} />
            ) : (
              <span className="flex size-full flex-col items-center justify-center gap-1 p-1 text-center">
                <FileText className="size-5 text-muted-foreground" />
                <span className="line-clamp-2 text-[9px] break-all text-muted-foreground">{f.name}</span>
              </span>
            )}
            <button
              type="button"
              onClick={() => onRemove(f)}
              disabled={disabled}
              aria-label={`Remove ${f.name}`}
              className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-black/70 text-white opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none"
            >
              <X className="size-3" />
            </button>
          </li>
        ))}
        <li>
          <button
            type="button"
            onClick={onAdd}
            disabled={disabled || files.length >= 20}
            aria-label="Add more files"
            className="flex aspect-square w-full items-center justify-center rounded-lg border border-dashed text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <Plus className="size-4" />
          </button>
        </li>
      </ul>
      <p className="mt-auto text-[11px] leading-snug text-muted-foreground">Nothing is sent yet. Add a note on the left if you like, then press “Animate my file{files.length > 1 ? "s" : ""}”.</p>
    </div>
  );
}

/** A picked image, read as a data URL (nothing to free afterwards). */
function ImageThumb({ file }: { file: File }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const r = new FileReader();
    r.onload = () => setSrc(typeof r.result === "string" ? r.result : null);
    r.readAsDataURL(file);
    return () => r.abort();
  }, [file]);
  // eslint-disable-next-line @next/next/no-img-element
  return src ? <img src={src} alt={file.name} className="size-full object-cover" /> : <span className="pm-shimmer block size-full" />;
}
