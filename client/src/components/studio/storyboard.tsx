import { useEffect, useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { reducedMotion } from "@/components/auth/motion";
import type { Mood } from "@backend/lib/types";
import type { Layout } from "@backend/runtime/types";
import { getTemplate, structureFor, type StartOptions, type Template } from "@backend/lib/start-options";

/** Accent of the miniature slides for each mood (the storyboard is the start screen's one colourful moment). */
const MOOD_ACCENT: Record<Mood, string> = {
  energetic: "oklch(0.76 0.16 55)",
  calm: "oklch(0.74 0.1 195)",
  playful: "oklch(0.74 0.16 340)",
  elegant: "oklch(0.8 0.1 85)",
  techy: "oklch(0.76 0.13 230)",
  bold: "oklch(0.66 0.2 25)",
};
/** How long each frame "plays": calm moods linger, energetic ones move on quickly. */
const MOOD_PACE: Record<Mood, number> = { energetic: 700, bold: 800, playful: 900, techy: 1000, elegant: 1300, calm: 1500 };

const LAYOUT_NAME: Record<Layout, string> = {
  hero: "Title",
  "title-bullets": "Bullets",
  "split-image": "Image + text",
  stats: "Stats",
  "big-number": "Big number",
  chart: "Chart",
  cards: "Cards",
  timeline: "Timeline",
  quote: "Quote",
  closing: "Closing",
  showcase: "Showcase",
  visual: "Visual",
};

/** Without a template the director picks the structure; this is a typical one to sketch. */
const GENERIC = { structure: ["hero", "title-bullets", "cards", "timeline", "closing"] } as Pick<Template, "structure"> as Template;
const AUTO_SLIDES = 5;

/** The topic as it would open the video: the first sentence of the prompt, kept short. */
function topicOf(prompt: string): string {
  const first = prompt.trim().split(/(?<=[.!?])\s|\n/)[0] ?? "";
  return first.length > 56 ? `${first.slice(0, 54).trimEnd()}…` : first;
}

/**
 * Live storyboard on the studio start screen: a sketch of the video that follows the prompt and the start options
 * as they change — one frame per slide in the template's suggested layouts, the topic on the title slide, the mood's
 * accent and pacing. It is a preview of the plan's shape; the director still adapts it to the topic.
 */
export function Storyboard({ prompt, opts, dragging, disabled, onUpload }: { prompt: string; opts: StartOptions; dragging: boolean; disabled: boolean; onUpload: () => void }) {
  const template = getTemplate(opts.template);
  const auto = !opts.slides && !template;
  const count = opts.slides ?? template?.slides ?? AUTO_SLIDES;
  const layouts = structureFor(template ?? GENERIC, count);
  const mood = opts.mood ?? template?.mood;
  const accent = mood ? MOOD_ACCENT[mood] : "var(--primary)";
  const topic = topicOf(prompt);

  // the playhead steps through the frames like the video playing (paused on hover, still with reduced motion)
  const [playing, setPlaying] = useState(0);
  const [paused, setPaused] = useState(false);
  const pace = mood ? MOOD_PACE[mood] : 1100;
  useEffect(() => {
    if (paused || reducedMotion()) return;
    const t = setInterval(() => setPlaying((i) => (i + 1) % layouts.length), pace);
    return () => clearInterval(t);
  }, [paused, pace, layouts.length]);
  const current = playing % layouts.length;

  const caption = [template?.name, opts.audience, mood, opts.language].filter(Boolean).join(" · ");

  return (
    <div
      className="relative flex flex-1 flex-col gap-4 p-4"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">Storyboard</p>
          <p className="mt-0.5 text-xs leading-4 text-muted-foreground">{caption || "Updates as you type"}</p>
        </div>
        <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">{auto ? "~5 slides" : `${count} slides`}</span>
      </div>

      <ol aria-label={`Suggested storyboard: ${layouts.map((l, i) => `${i + 1}. ${LAYOUT_NAME[l]}`).join(", ")}`} className="grid grid-cols-2 gap-x-3 gap-y-3">
        {layouts.map((layout, i) => (
          <li key={`${count}-${i}-${layout}`} className="animate-in fade-in slide-in-from-bottom-1 duration-300 motion-reduce:animate-none" style={{ animationDelay: `${Math.min(i, 6) * 40}ms`, animationFillMode: "both" }}>
            <div
              aria-hidden
              className={cn(
                "relative aspect-video overflow-hidden rounded-md border bg-background transition-[border-color,opacity] duration-200",
                auto && "border-dashed",
                i === current ? "border-foreground/30" : "opacity-80",
              )}
            >
              <Wireframe layout={layout} accent={accent} topic={i === 0 ? topic : ""} />
              <span className="absolute top-1 left-1.5 font-mono text-[9px] text-muted-foreground tabular-nums">{String(i + 1).padStart(2, "0")}</span>
              {i === current && <span className="absolute inset-x-0 bottom-0 h-0.5" style={{ background: accent }} />}
            </div>
            <span className="mt-1 block text-xs text-muted-foreground">{LAYOUT_NAME[layout]}</span>
          </li>
        ))}
      </ol>

      <p className="text-xs leading-5 text-muted-foreground">
        {auto ? "The director picks the length and layouts for your topic." : "A suggested shape: the director adapts it to your topic."}
      </p>

      <div className="mt-auto flex flex-wrap items-center gap-2 border-t pt-3">
        <Button variant="outline" size="sm" onClick={onUpload} disabled={disabled}>
          <Upload /> Animate your slides
        </Button>
        <span className="text-xs text-muted-foreground">or drop .pptx, .pdf, .md, .txt or images</span>
      </div>

      {dragging && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-background/80">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Upload className="size-4" /> Drop to animate your slides
          </p>
        </div>
      )}
    </div>
  );
}

/** A tiny sketch of one slide layout: neutral bars, with the mood's accent on the element that leads. */
function Wireframe({ layout, accent, topic }: { layout: Layout; accent: string; topic: string }) {
  const line = "rounded-full bg-foreground/15";
  const lead = { background: accent };
  const title = <span className="block h-1.5 w-1/2 rounded-full" style={lead} />;
  const rows = (n: number) => (
    <span className="mt-2 flex flex-col gap-1">
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className="flex items-center gap-1">
          <span className="size-1 rounded-full bg-foreground/30" />
          <span className={cn("h-1", line)} style={{ width: `${70 - i * 12}%` }} />
        </span>
      ))}
    </span>
  );
  const pad = "absolute inset-0 flex flex-col px-[10%] pt-[16%] pb-[10%]";

  switch (layout) {
    case "hero":
      return (
        <span className={cn(pad, "items-center justify-center pt-[10%] text-center")}>
          {topic ? (
            <span className="line-clamp-2 text-[10px] leading-tight font-medium text-foreground">{topic}</span>
          ) : (
            <span className="block h-2 w-3/4 rounded-full" style={lead} />
          )}
          <span className={cn("mt-1.5 h-1 w-2/5", line)} />
        </span>
      );
    case "title-bullets":
      return (
        <span className={pad}>
          {title}
          {rows(3)}
        </span>
      );
    case "split-image":
      return (
        <span className={cn(pad, "flex-row gap-2")}>
          <span className="flex flex-1 flex-col">
            <span className="block h-1.5 w-3/4 rounded-full" style={lead} />
            {rows(2)}
          </span>
          <span className="w-2/5 rounded-sm bg-foreground/10" />
        </span>
      );
    case "stats":
      return (
        <span className={pad}>
          {title}
          <span className="mt-2 grid flex-1 grid-cols-3 gap-1">
            {[0, 1, 2].map((i) => (
              <span key={i} className="flex flex-col justify-center gap-1 rounded-sm bg-foreground/[0.06] px-1">
                <span className="h-1.5 w-2/3 rounded-full" style={lead} />
                <span className={cn("h-0.5 w-full", line)} />
              </span>
            ))}
          </span>
        </span>
      );
    case "big-number":
      return (
        <span className={cn(pad, "items-center justify-center pt-[10%]")}>
          <span className="h-4 w-2/5 rounded-sm" style={lead} />
          <span className={cn("mt-1.5 h-1 w-1/2", line)} />
        </span>
      );
    case "chart":
      return (
        <span className={pad}>
          {title}
          <span className="mt-2 flex flex-1 items-end gap-1 border-b border-foreground/15">
            {[40, 55, 48, 70, 90].map((h, i) => (
              <span key={i} className="flex-1 rounded-t-[1px]" style={i === 4 ? { ...lead, height: `${h}%` } : { height: `${h}%`, background: "color-mix(in oklch, var(--foreground) 18%, transparent)" }} />
            ))}
          </span>
        </span>
      );
    case "cards":
      return (
        <span className={pad}>
          {title}
          <span className="mt-2 grid flex-1 grid-cols-3 gap-1">
            {[0, 1, 2].map((i) => (
              <span key={i} className="flex flex-col gap-0.5 rounded-sm border border-foreground/10 p-0.5">
                <span className="size-1 rounded-full" style={lead} />
                <span className={cn("h-0.5 w-full", line)} />
                <span className={cn("h-0.5 w-2/3", line)} />
              </span>
            ))}
          </span>
        </span>
      );
    case "timeline":
      return (
        <span className={pad}>
          {title}
          <span className="relative mt-auto mb-[12%] flex items-center justify-between">
            <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-foreground/20" />
            {[0, 1, 2, 3].map((i) => (
              <span key={i} className="relative size-1.5 rounded-full" style={i === 0 ? lead : { background: "color-mix(in oklch, var(--foreground) 35%, transparent)" }} />
            ))}
          </span>
        </span>
      );
    case "quote":
      return (
        <span className={cn(pad, "justify-center pt-[10%]")}>
          <span className="font-serif text-sm leading-none" style={{ color: accent }}>
            “
          </span>
          <span className={cn("mt-1 h-1 w-full", line)} />
          <span className={cn("mt-1 h-1 w-3/4", line)} />
          <span className={cn("mt-1.5 h-0.5 w-1/4", line)} />
        </span>
      );
    case "closing":
      return (
        <span className={cn(pad, "items-center justify-center pt-[10%]")}>
          <span className={cn("h-1.5 w-1/2", line)} />
          <span className="mt-2 h-2 w-1/3 rounded-full" style={lead} />
        </span>
      );
    case "showcase":
      return (
        <span className={cn(pad, "pt-[12%]")}>
          <span className="block h-1 w-1/3 rounded-full" style={lead} />
          <span className="mt-1.5 flex-1 rounded-sm border border-foreground/15 bg-foreground/[0.06]" />
        </span>
      );
    case "visual":
      // text on the left, the drawn subject (a ring with orbiting dots) on the right
      return (
        <span className={cn(pad, "flex-row items-center gap-1.5")}>
          <span className="flex flex-1 flex-col gap-1">
            <span className="block h-1 w-3/4 rounded-full" style={lead} />
            <span className="block h-3 w-full rounded-sm bg-foreground/10" />
          </span>
          <span className="relative aspect-square h-[70%] rounded-full border border-foreground/30">
            <span className="absolute inset-[35%] rounded-full" style={lead} />
          </span>
        </span>
      );
  }
}
