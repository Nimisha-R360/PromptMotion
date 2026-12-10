import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, Clapperboard, ChevronLeft, ChevronRight, Copy, Film, Lightbulb, Loader2, Mic, Minus, MoreHorizontal, Pause, Play, Plus, Redo2, SkipBack, Sparkles, StepBack, StepForward, Trash2, Undo2, X, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { Registry } from "@/lib/api";
import type { Theme } from "@backend/runtime/themes";
import type { Project } from "@backend/lib/types";
import { SlideThumb } from "./slide-thumb";
import { voiceState } from "./voice-panel";

/** seconds two scenes overlap during a transition (backend/runtime/player.ts TRANSITION) */
const TRANSITION = 0.9;
/** slide length limits of the slide PATCH (seconds) */
const MIN_DUR = 3;
const MAX_DUR = 20;
const ZOOM_MIN = 6;
const ZOOM_MAX = 120;

/** Scene times the player reported (pm:ready), for the designs they were built from. */
export interface PlayerTiming {
  key: string;
  total: number;
  scenes: { start: number; end: number }[];
}

export type TimelineEdit = { op: "move"; index: number; to: number } | { op: "duplicate" | "delete"; index: number };

interface Clip {
  /** the slide's position in the project */
  index: number;
  /** its position among the designed slides (= the player's scene number) */
  scene: number;
  start: number;
  /** where the next clip starts (or the end of the video): the clip's span on the timeline */
  end: number;
  /** how long the scene really plays (animations and voiceover can make it longer than the slide's setting) */
  plays: number;
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const roundHalf = (s: number) => Math.round(s * 2) / 2;
const clampDur = (s: number) => Math.min(MAX_DUR, Math.max(MIN_DUR, roundHalf(s)));

/**
 * Flow-style timeline under the player (a scene builder for the video): every designed slide is a clip as long as it
 * plays, on a time ruler, with the playhead following the player. Click the ruler to jump there, click a clip to
 * select it, drag its right edge to trim its length, and duplicate or remove it; in Arrange mode drag clips to
 * reorder them. Lanes under the clips show the voiceover and the background videos.
 */
export function Timeline({
  project,
  theme,
  registry,
  frameRef,
  timing,
  timingKey,
  view,
  previewIndex,
  busy,
  playing,
  onSelect,
  onShowAll,
  onDuration,
  onEdit,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onAdd,
  onAddShot,
  generating,
}: {
  project: Project;
  theme?: Theme;
  registry: Registry | null;
  frameRef: React.RefObject<HTMLIFrameElement | null>;
  timing: PlayerTiming | null;
  /** the key the current designs give a timing (timing for other designs is ignored) */
  timingKey: string;
  view: "slide" | "all" | "web";
  previewIndex: number;
  busy: boolean;
  playing: boolean;
  /** select a slide for editing (shows it in the slide view) */
  onSelect: (index: number) => void;
  /** switch the player to the full video (to play or jump to a time) */
  onShowAll: () => void;
  onDuration: (index: number, seconds: number) => void;
  onEdit: (edit: TimelineEdit) => void;
  /** undo / redo of timeline edits (move, duplicate, remove) */
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** the +: add a slide after `after` and design it (from a description, or the story's next slide without one) */
  onAdd: (after: number, prompt?: string) => void;
  /** the +: add an AI shot (a picture / clip made with the AI film tools) after `after`, from a description */
  onAddShot?: (after: number, description: string) => void;
  /** the slide the AI is designing right now (its placeholder shows the progress) */
  generating: number | null;
}) {
  const designed = useMemo(() => project.slides.filter((s) => s.spec), [project.slides]);
  const pending = project.slides.filter((s) => !s.spec);
  const locked = busy || project.stage === "outline";

  // clip times: the player's own scene times when it reported them for these designs, else an estimate
  const clips = useMemo<Clip[]>(() => {
    const known = timing && timing.key === timingKey ? timing.scenes : [];
    const out: Clip[] = [];
    let cursor = 0;
    designed.forEach((s, k) => {
      const spec = s.spec!;
      const voice = project.voiceover.on && spec.voice ? (k === 0 ? 0.4 : 0.6) + spec.voice.duration + 1 : 0;
      const start = known[k]?.start ?? (k === 0 ? 0 : cursor - TRANSITION);
      const plays = known[k] ? known[k].end - known[k].start : Math.max(spec.duration || 6, voice);
      cursor = start + plays;
      out.push({ index: s.index, scene: k, start, end: cursor, plays });
    });
    // a clip's span reaches to where the next one starts: clips sit edge to edge, the overlap is the transition
    out.forEach((c, k) => (c.end = out[k + 1]?.start ?? c.end));
    return out;
  }, [designed, timing, timingKey, project.voiceover.on]);
  const total = clips.length ? clips[clips.length - 1].end : 0;

  // zoom: pixels per second; "fit" follows the strip's width until the user zooms
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  // "fit" leaves room for the + after the last clip
  const fit = total > 0 && width > 0 ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, (width - 24 - (busy || project.stage === "outline" ? 0 : 64)) / total)) : 24;
  const pps = zoom ?? fit;
  const ppsRef = useRef(pps);
  const zoomBy = (f: number) => setZoom(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, pps * f)));

  // the selected clip: the slide being edited; in the full video, a clicked clip (without reloading the player)
  const [picked, setPicked] = useState(previewIndex);
  const [lastPreview, setLastPreview] = useState(previewIndex);
  if (lastPreview !== previewIndex) {
    setLastPreview(previewIndex);
    setPicked(previewIndex);
  }
  const selected = view === "all" ? picked : previewIndex;
  const selSlide = project.slides[selected];

  // playhead and time: follow the player's clock without re-rendering every frame
  const headRef = useRef<HTMLDivElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const tRef = useRef(0);
  const [scene, setScene] = useState(-1);
  /** whole seconds of the playhead (for the ruler's accessible value) */
  const [sec, setSec] = useState(0);
  const pendingSeek = useRef<number | null>(null);
  const totalRef = useRef(total);
  const followRef = useRef(true);
  useEffect(() => {
    const place = (t: number) => {
      tRef.current = t;
      setSec((p) => (p === Math.floor(t) ? p : Math.floor(t)));
      const x = t * ppsRef.current;
      if (headRef.current) headRef.current.style.transform = `translateX(${x}px)`;
      if (timeRef.current) timeRef.current.textContent = `${fmt(t)} / ${fmt(totalRef.current)}`;
      // keep the playhead in sight while it plays (unless the user is scrolling the timeline)
      const el = scrollRef.current;
      if (el && followRef.current && (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 24)) el.scrollLeft = Math.max(0, x - 24);
    };
    const onMessage = (e: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || e.source !== frame.contentWindow) return;
      const d = e.data as { type?: unknown; t?: unknown; scene?: unknown } | null;
      if (d?.type === "pm:ready" && pendingSeek.current != null) {
        frame.contentWindow?.postMessage({ type: "pm:seek", t: pendingSeek.current }, "*");
        pendingSeek.current = null;
      }
      if (d?.type === "pm:time" && typeof d.t === "number") {
        place(d.t);
        const sc = typeof d.scene === "number" ? d.scene : -1;
        setScene((p) => (p === sc ? p : sc));
      }
    };
    window.addEventListener("message", onMessage);
    place(tRef.current);
    return () => window.removeEventListener("message", onMessage);
  }, [frameRef]);
  // zoom changed: move the playhead to the same time
  useLayoutEffect(() => {
    ppsRef.current = pps;
    totalRef.current = total;
    if (headRef.current) headRef.current.style.transform = `translateX(${tRef.current * pps}px)`;
    if (timeRef.current) timeRef.current.textContent = `${fmt(tRef.current)} / ${fmt(total)}`;
  }, [pps, total]);

  const post = (msg: Record<string, unknown>) => frameRef.current?.contentWindow?.postMessage(msg, "*");
  /** jump the player to `t`: right away in a video view, or after switching from the web page */
  const seek = (t: number) => {
    const at = Math.min(total, Math.max(0, t));
    if (view === "web") {
      pendingSeek.current = at;
      onShowAll();
      return;
    }
    post({ type: "pm:seek", t: at });
  };
  const togglePlay = () => {
    if (view === "web") {
      pendingSeek.current = tRef.current;
      onShowAll();
      return;
    }
    post({ type: playing ? "pm:pause" : "pm:play" });
  };
  const toStart = () => seek(0);

  // the clip under the playhead (the slide being edited in the slide view): previous / next clip step from it
  const current = view === "slide" ? clips.findIndex((c) => c.index === previewIndex) : scene >= 0 ? scene : clips.findIndex((c) => c.index === selected);
  const stepClip = (dir: -1 | 1) => {
    const here = clips[current];
    // like a media player: "previous" first goes back to the start of the clip that is playing
    if (dir === -1 && view === "all" && here && tRef.current - here.start > 1.5 + (here.scene > 0 ? TRANSITION : 0)) return clickClip(here);
    const to = clips[Math.min(clips.length - 1, Math.max(0, (current < 0 ? 0 : current) + dir))];
    if (to) clickClip(to);
  };
  // keyboard (while focus is in the timeline): Space / K play-pause, Home start, Shift+←/→ previous / next clip
  const onKeyDown = (e: React.KeyboardEvent) => {
    const el = e.target as HTMLElement;
    if (el.closest("input, textarea, [contenteditable=true], [role=menu]")) return;
    if ((e.key === " " && el.tagName !== "BUTTON") || e.key === "k" || e.key === "K") togglePlay();
    else if (e.key === "Home") toStart();
    else if (e.shiftKey && e.key === "ArrowLeft") stepClip(-1);
    else if (e.shiftKey && e.key === "ArrowRight") stepClip(1);
    else return;
    e.preventDefault();
  };

  // undo / redo: ⌘/Ctrl+Z, ⌘/Ctrl+Shift+Z or Ctrl+Y anywhere in the studio, except while typing
  const historyRef = useRef({ canUndo, canRedo, onUndo, onRedo, locked });
  useEffect(() => {
    historyRef.current = { canUndo, canRedo, onUndo, onRedo, locked };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      const redo = (k === "z" && e.shiftKey) || (k === "y" && !e.shiftKey);
      if (!redo && !(k === "z" && !e.shiftKey)) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest?.("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
      const h = historyRef.current;
      e.preventDefault();
      if (h.locked) return;
      if (redo && h.canRedo) h.onRedo();
      else if (!redo && h.canUndo) h.onUndo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // hover on the ruler: a faint line through the lanes and the time under the pointer (moved by refs, no re-render)
  const hoverRef = useRef<HTMLDivElement>(null);
  const hoverTimeRef = useRef<HTMLSpanElement>(null);
  const showHover = (clientX: number) => {
    const line = hoverRef.current;
    if (!line || !total) return;
    const t = Math.min(total, Math.max(0, timeAt(clientX)));
    line.style.transform = `translateX(${t * pps}px)`;
    line.style.opacity = "1";
    if (hoverTimeRef.current) hoverTimeRef.current.textContent = fmt(t);
  };
  const hideHover = () => {
    if (hoverRef.current) hoverRef.current.style.opacity = "0";
  };

  const clickClip = (c: Clip) => {
    setPicked(c.index);
    if (view === "slide") onSelect(c.index);
    else seek(c.start + (c.scene > 0 ? 0.01 + TRANSITION : 0.01));
  };
  const timeAt = (clientX: number) => {
    const el = scrollRef.current!;
    const r = el.getBoundingClientRect();
    return (clientX - r.left + el.scrollLeft - 12) / pps;
  };

  // Arrange mode (as in Flow): clips can be dragged to reorder and removed; outside it a click selects and the edge trims
  const [arrange, setArrange] = useState(false);
  // drag a clip to reorder: the drop point is the gap before or after the clip under the pointer
  const [drag, setDrag] = useState<{ from: number; gap: number | null } | null>(null);
  const dropTo = (from: number, gap: number) => (gap > from ? gap - 1 : gap);
  const onDragOverClip = (e: React.DragEvent, c: Clip) => {
    if (!drag) return;
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const gap = e.clientX < r.left + r.width / 2 ? c.index : c.index + 1;
    if (drag.gap !== gap) setDrag({ ...drag, gap });
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (drag?.gap != null) {
      const to = dropTo(drag.from, drag.gap);
      if (to !== drag.from) onEdit({ op: "move", index: drag.from, to });
    }
    setDrag(null);
  };

  // trim: drag a clip's right edge; the length snaps to half seconds within the slide limits
  const [trim, setTrim] = useState<{ index: number; dur: number } | null>(null);
  const startTrim = (e: React.PointerEvent, c: Clip) => {
    const spec = project.slides[c.index].spec!;
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const d0 = spec.duration;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    let dur = d0;
    setTrim({ index: c.index, dur });
    const move = (ev: PointerEvent) => {
      dur = clampDur(d0 + (ev.clientX - x0) / ppsRef.current);
      setTrim({ index: c.index, dur });
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      setTrim(null);
      if (dur !== d0) onDuration(c.index, dur);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  // ruler: a label every 1/2/5/10/15/30/60 s, whichever keeps labels ≥ 56 px apart
  const step = [1, 2, 5, 10, 15, 30, 60].find((s) => s * pps >= 56) ?? 120;
  const span = Math.max(total, width / pps);
  const ticks = Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => i * step);
  const transitionName = (id: string | undefined) => registry?.components.find((c) => c.id === id)?.name ?? id ?? "transition";
  const showVoice = project.voiceover.on && clips.some((c) => project.slides[c.index].spec?.voice);
  const showBroll = clips.some((c) => project.slides[c.index].spec?.backdrop);
  const trackW = span * pps + 24;
  const selSpec = selSlide?.spec;

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2 pb-3" onKeyDown={onKeyDown}>
      {/* transport (centre), the selected clip (left), Arrange and zoom (right): Flow's scene builder bar */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 @3xl/preview:grid @3xl/preview:grid-cols-[1fr_auto_1fr]">
        <div className="flex min-w-0 items-center gap-1">
          {selSpec && (
            <div className="flex min-w-0 flex-wrap items-center gap-0.5" aria-label={`Clip ${selected + 1}`}>
              <span className="mr-1 hidden max-w-40 truncate text-xs font-medium text-foreground/90 @xl/preview:inline" title={selSpec.title}>
                {selSpec.title}
              </span>
              <span className="flex items-center rounded-full bg-muted/70 p-0.5">
                <Button variant="ghost" size="icon" className="size-6 rounded-full" disabled={locked || selSpec.duration <= MIN_DUR} onClick={() => onDuration(selected, clampDur(selSpec.duration - 0.5))} aria-label="Shorter by half a second" title="Shorter (−0.5s)">
                  <Minus className="size-3" />
                </Button>
                <span className="w-8 text-center font-mono text-[11px] tabular-nums" title="Length of this slide">
                  {selSpec.duration}s
                </span>
                <Button variant="ghost" size="icon" className="size-6 rounded-full" disabled={locked || selSpec.duration >= MAX_DUR} onClick={() => onDuration(selected, clampDur(selSpec.duration + 0.5))} aria-label="Longer by half a second" title="Longer (+0.5s)">
                  <Plus className="size-3" />
                </Button>
              </span>
              {arrange && (
                <>
                  <Button variant="ghost" size="icon" className="size-7 rounded-full" disabled={locked || selected === 0} onClick={() => onEdit({ op: "move", index: selected, to: selected - 1 })} aria-label="Move earlier" title="Move earlier">
                    <ChevronLeft className="size-3.5" />
                  </Button>
                  <Button variant="ghost" size="icon" className="size-7 rounded-full" disabled={locked || selected >= project.slides.length - 1} onClick={() => onEdit({ op: "move", index: selected, to: selected + 1 })} aria-label="Move later" title="Move later">
                    <ChevronRight className="size-3.5" />
                  </Button>
                </>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-7 rounded-full" disabled={locked} aria-label="More clip actions" title="More">
                    <MoreHorizontal className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onSelect={() => onEdit({ op: "duplicate", index: selected })}>
                    <Copy /> Duplicate clip
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" disabled={project.slides.length <= 1} onSelect={() => onEdit({ op: "delete", index: selected })}>
                    <Trash2 /> Remove clip
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
        </div>

        <div className="order-first flex w-full items-center justify-center gap-1.5 @3xl/preview:order-none @3xl/preview:w-auto">
          <Button variant="ghost" size="icon" className="size-8 rounded-full" onClick={toStart} disabled={!total} aria-label="Go to the start" title="Go to the start (Home)">
            <SkipBack className="size-4" />
          </Button>
          <Button variant="ghost" size="icon" className="size-8 rounded-full" onClick={() => stepClip(-1)} disabled={!total} aria-label="Previous clip" title="Previous clip (Shift+←)">
            <StepBack className="size-4" />
          </Button>
          <Button
            size="icon"
            className="size-9 rounded-full bg-foreground text-background hover:bg-foreground/85"
            onClick={togglePlay}
            disabled={!total}
            aria-label={playing ? "Pause" : "Play"}
            title={playing ? "Pause (Space)" : "Play (Space)"}
          >
            {playing ? <Pause className="size-4 fill-current" /> : <Play className="ml-0.5 size-4 fill-current" />}
          </Button>
          <Button variant="ghost" size="icon" className="size-8 rounded-full" onClick={() => stepClip(1)} disabled={!total || current >= clips.length - 1} aria-label="Next clip" title="Next clip (Shift+→)">
            <StepForward className="size-4" />
          </Button>
          <span ref={timeRef} className="min-w-20 pl-1 text-xs text-muted-foreground tabular-nums">
            0:00 / {fmt(total)}
          </span>
        </div>

        <div className="flex items-center justify-end gap-1">
          <span className="flex items-center rounded-full bg-muted/70 p-0.5">
            <Button variant="ghost" size="icon" className="size-6 rounded-full" onClick={onUndo} disabled={locked || !canUndo} aria-label="Undo" title="Undo (Ctrl+Z)">
              <Undo2 className="size-3" />
            </Button>
            <Button variant="ghost" size="icon" className="size-6 rounded-full" onClick={onRedo} disabled={locked || !canRedo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)">
              <Redo2 className="size-3" />
            </Button>
          </span>
          <Button
            variant={arrange ? "secondary" : "ghost"}
            size="sm"
            className="h-7 gap-1.5 rounded-full px-3 text-xs"
            onClick={() => setArrange((a) => !a)}
            disabled={locked}
            aria-pressed={arrange}
            title="Arrange: drag clips to reorder, or remove them"
          >
            <ArrowLeftRight className="size-3.5" /> Arrange
          </Button>
          <span className="flex items-center rounded-full bg-muted/70 p-0.5">
            <Button variant="ghost" size="icon" className="size-6 rounded-full" onClick={() => zoomBy(1 / 1.5)} disabled={pps <= ZOOM_MIN} aria-label="Zoom out" title="Zoom out">
              <ZoomOut className="size-3" />
            </Button>
            <Button variant="ghost" size="sm" className={cn("h-6 rounded-full px-2 text-[11px]", zoom == null && "bg-background shadow-sm")} onClick={() => setZoom(null)} title="Fit the whole video">
              Fit
            </Button>
            <Button variant="ghost" size="icon" className="size-6 rounded-full" onClick={() => zoomBy(1.5)} disabled={pps >= ZOOM_MAX} aria-label="Zoom in" title="Zoom in">
              <ZoomIn className="size-3" />
            </Button>
          </span>
        </div>
      </div>

      {/* tracks */}
      <div
        ref={scrollRef}
        className="relative overflow-x-auto overflow-y-hidden"
        onPointerDown={() => (followRef.current = false)}
        onPointerUp={() => (followRef.current = true)}
        onWheel={(e) => {
          // ctrl/⌘ + wheel zooms, like video editors
          if (!(e.ctrlKey || e.metaKey)) return;
          e.preventDefault();
          zoomBy(e.deltaY < 0 ? 1.25 : 0.8);
        }}
      >
        <div className="relative px-3 pt-1" style={{ width: trackW + (locked ? 0 : 64) }}>
          {/* ruler: click or drag to scrub */}
          <div
            className="relative h-5 cursor-pointer select-none"
            role="slider"
            tabIndex={0}
            aria-label="Timeline position"
            aria-valuemin={0}
            aria-valuemax={Math.round(total)}
            aria-valuenow={sec}
            onPointerDown={(e) => {
              if (!total) return;
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              seek(timeAt(e.clientX));
            }}
            onPointerMove={(e) => {
              showHover(e.clientX);
              if (e.buttons === 1 && total && view !== "web") seek(timeAt(e.clientX));
            }}
            onPointerLeave={hideHover}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") seek(tRef.current + 1);
              else if (e.key === "ArrowLeft") seek(tRef.current - 1);
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            {ticks.map((t) => (
              <span key={t} className="absolute top-0 flex h-full items-center" style={{ left: t * pps }}>
                <span className="-translate-x-1/2 text-[10px] leading-none text-muted-foreground/80 tabular-nums">{fmt(t)}</span>
              </span>
            ))}
            {ticks.slice(0, -1).map((t) => (
              <span key={`m${t}`} aria-hidden className="absolute top-1/2 size-0.5 -translate-y-1/2 rounded-full bg-muted-foreground/40" style={{ left: (t + step / 2) * pps }} />
            ))}
          </div>

          {/* video track */}
          <ol className="relative mt-1.5 h-[72px]" aria-label="Clips" onDragOver={(e) => drag && e.preventDefault()} onDrop={onDrop}>
            {clips.map((c) => {
              const s = project.slides[c.index];
              const spec = s.spec!;
              const trimming = trim?.index === c.index;
              // while trimming, the clip grows / shrinks by the change in length
              const w = Math.max(14, (c.end - c.start + (trimming ? trim.dur - spec.duration : 0)) * pps - 4);
              const isSel = c.index === selected;
              const live = scene === c.scene && playing;
              // an AI shot's slide has no title on screen: its shot's title names it
              const name = s.brief.film ? s.brief.title : spec.title;
              const longer = c.plays - spec.duration > 0.5;
              return (
                <li key={s.id} className="group/clip absolute top-0 h-full" style={{ left: c.start * pps, width: w }} onDragOver={(e) => onDragOverClip(e, c)}>
                  <button
                    type="button"
                    draggable={arrange && !locked}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", String(c.index));
                      setDrag({ from: c.index, gap: null });
                    }}
                    onDragEnd={() => setDrag(null)}
                    onClick={() => clickClip(c)}
                    onDoubleClick={() => view !== "slide" && onSelect(c.index)}
                    aria-pressed={isSel}
                    aria-label={`Clip ${c.index + 1}: ${name}${s.brief.film ? " (AI shot)" : ""}, ${spec.duration} seconds (${s.status === "review" ? "in review" : s.status})`}
                    title={`${c.index + 1}. ${name}${s.brief.film ? " (AI shot)" : ""} · ${spec.duration}s${longer ? ` (plays ${c.plays.toFixed(1)}s: its animations or voiceover need longer)` : ""}${view !== "slide" ? " · double-click to edit" : ""}`}
                    className={cn(
                      "relative flex size-full overflow-hidden rounded-xl bg-muted text-left transition-[box-shadow,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isSel ? "ring-2 ring-foreground" : "hover:ring-1 hover:ring-foreground/40",
                      live && !isSel && "ring-1 ring-foreground/60",
                      drag?.from === c.index && "opacity-40",
                      arrange && !locked && "cursor-grab active:cursor-grabbing",
                    )}
                  >
                    {/* the slide's still, repeated along the clip like film frames */}
                    <span className="pointer-events-none flex h-full shrink-0">
                      {Array.from({ length: Math.max(1, Math.min(8, Math.ceil(w / 128))) }, (_, i) => (
                        <span key={i} className="relative block aspect-video h-full shrink-0 overflow-hidden">
                          <SlideThumb spec={spec} theme={theme} projectId={project.id} poster={s.brief.film ? (s.brief.film.poster ?? null) : undefined} />
                        </span>
                      ))}
                    </span>
                    {/* number and title, readable over the stills */}
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end gap-1 bg-linear-to-t from-black/75 via-black/35 to-transparent px-1.5 pt-4 pb-1 text-[10px] leading-none text-white">
                      <span className="font-mono tabular-nums opacity-80">{String(c.index + 1).padStart(2, "0")}</span>
                      {w > 96 && <span className="min-w-0 flex-1 truncate font-medium">{name}</span>}
                    </span>
                    {/* length: shown on hover, on the selected clip and while trimming */}
                    <span
                      className={cn(
                        "pointer-events-none absolute right-3.5 bottom-1 rounded-md bg-black/65 px-1.5 py-px text-[10px] leading-none text-white tabular-nums opacity-0 transition-opacity group-hover/clip:opacity-100",
                        (isSel || trimming) && "opacity-100",
                      )}
                    >
                      {trimming ? trim.dur : spec.duration}s
                    </span>
                    {s.status !== "approved" && <span className={cn("pointer-events-none absolute top-1.5 left-1.5 size-1.5 rounded-full", s.status === "review" ? "bg-amber-400" : "bg-muted-foreground/60")} aria-hidden />}
                    {s.brief.film ? (
                      <Clapperboard className="pointer-events-none absolute top-1.5 right-3 size-3 text-white/90 drop-shadow" aria-hidden />
                    ) : (
                      spec.backdrop && <Film className="pointer-events-none absolute top-1.5 right-3 size-3 text-white/90 drop-shadow" aria-hidden />
                    )}
                  </button>
                  {/* Arrange: remove the clip */}
                  {arrange && !locked && project.slides.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onEdit({ op: "delete", index: c.index })}
                      aria-label={`Remove clip ${c.index + 1}`}
                      title="Remove clip"
                      className="absolute -top-1.5 -right-1.5 z-20 flex size-5 items-center justify-center rounded-full bg-foreground text-background shadow transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                  {/* trim handle (right edge), shown on the selected clip and on hover */}
                  {!locked && !arrange && (
                    <span
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`Trim clip ${c.index + 1}`}
                      title="Drag to change the length"
                      onPointerDown={(e) => startTrim(e, c)}
                      className={cn(
                        "absolute top-0 right-0 z-10 flex h-full w-2.5 cursor-ew-resize items-center justify-center rounded-r-xl bg-foreground opacity-0 transition-opacity group-hover/clip:opacity-70",
                        (isSel || trimming) && "opacity-100 group-hover/clip:opacity-100",
                      )}
                    >
                      <span className="h-5 w-0.5 rounded-full bg-background/70" />
                    </span>
                  )}
                  {/* drop marker */}
                  {drag && drag.gap === c.index && drag.from !== c.index && <span className="absolute -left-1 top-0 z-20 h-full w-0.5 rounded bg-foreground" />}
                  {drag && drag.gap === c.index + 1 && drag.from !== c.index && <span className="absolute -right-1 top-0 z-20 h-full w-0.5 rounded bg-foreground" />}
                </li>
              );
            })}
            {/* transitions between clips: a small mark in the gap (name on hover) */}
            {clips.slice(1).map((c) => {
              const id = project.slides[c.index].spec?.animations.transition;
              return (
                <li
                  key={`tr-${project.slides[c.index].id}`}
                  className="pointer-events-auto absolute top-1/2 z-10 h-4 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-muted-foreground/50"
                  style={{ left: c.start * pps - 2 }}
                  title={`Transition: ${transitionName(id)} (${TRANSITION}s)`}
                  aria-label={`Transition into clip ${c.index + 1}: ${transitionName(id)}`}
                />
              );
            })}
            {/* slides still to design: they join the timeline once designed */}
            {pending.map((s, i) => {
              const making = generating === s.index;
              return (
                <li key={s.id} className="absolute top-0 h-full w-28" style={{ left: total * pps + 4 + i * 116 }}>
                  <button
                    type="button"
                    onClick={() => onSelect(s.index)}
                    title={s.brief.film ? `${s.brief.title} (AI shot: no picture or clip yet)` : making ? `Designing: ${s.brief.title}` : `${s.brief.title} (not designed yet)`}
                    aria-label={`Slide ${s.index + 1}: ${s.brief.title}, ${s.brief.film ? "AI shot without a picture or clip yet" : making ? "being designed" : "not designed yet"}`}
                    className={cn(
                      "flex size-full flex-col items-center justify-center gap-1 overflow-hidden rounded-xl border border-dashed px-2 text-center text-[10px] leading-tight text-muted-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      making ? "pm-shimmer border-primary/60 text-foreground" : "border-muted-foreground/40 hover:border-muted-foreground/70",
                      s.index === selected && "ring-2 ring-foreground",
                    )}
                  >
                    {s.brief.film ? (
                      <>
                        <Clapperboard className="size-3.5" />
                        <span className="line-clamp-2">{String(s.index + 1).padStart(2, "0")} · AI shot, no picture yet</span>
                      </>
                    ) : making ? (
                      <>
                        <Loader2 className="size-3.5 animate-spin text-primary" />
                        <span className="line-clamp-2">{String(s.index + 1).padStart(2, "0")} · designing…</span>
                      </>
                    ) : (
                      <>{String(s.index + 1).padStart(2, "0")} · not designed yet</>
                    )}
                  </button>
                </li>
              );
            })}
            {/* add after the last clip (Flow's +): a copy of the last clip to build on */}
            {!locked && clips.length > 0 && (
              <li className="absolute top-1/2 -translate-y-1/2" style={{ left: total * pps + 8 + pending.length * 116 }}>
                <AddSlide
                  onGenerate={(prompt) => onAdd(clips[clips.length - 1].index, prompt)}
                  onAddShot={onAddShot && ((description) => onAddShot(project.slides.length - 1, description))}
                  onDuplicate={() => onEdit({ op: "duplicate", index: clips[clips.length - 1].index })}
                />
              </li>
            )}
          </ol>

          {/* voiceover lane */}
          {showVoice && (
            <div className="relative mt-1.5 h-4" aria-label="Voiceover">
              {clips.map((c) => {
                const spec = project.slides[c.index].spec!;
                if (!spec.voice) return null;
                const stale = voiceState(spec, project.voiceover) === "stale";
                return (
                  <span
                    key={c.index}
                    className={cn("absolute top-0 flex h-full items-center gap-1 overflow-hidden rounded-full px-1.5 text-[9px] text-white", stale ? "bg-amber-600/60" : "bg-sky-600/55")}
                    style={{ left: (c.start + (c.scene === 0 ? 0.4 : 0.6)) * pps, width: Math.max(6, spec.voice.duration * pps) }}
                    title={`Voiceover ${c.index + 1}: ${spec.voice.duration.toFixed(1)}s${stale ? " (out of date)" : ""}`}
                  >
                    <Mic className="size-2.5 shrink-0" />
                    <span className="truncate">{spec.voice.text}</span>
                  </span>
                );
              })}
            </div>
          )}

          {/* background video lane */}
          {showBroll && (
            <div className="relative mt-1 h-4" aria-label="Background videos">
              {clips.map((c) => {
                const b = project.slides[c.index].spec!.backdrop;
                if (!b) return null;
                return (
                  <span
                    key={c.index}
                    className="absolute top-0 flex h-full items-center gap-1 overflow-hidden rounded-full bg-violet-600/50 px-1.5 text-[9px] text-white"
                    style={{ left: c.start * pps, width: Math.max(6, (c.end - c.start) * pps - 4) }}
                    title={`Background video: ${b.query}${b.duration && b.duration < c.plays ? " (loops)" : ""}`}
                  >
                    <Film className="size-2.5 shrink-0" />
                    <span className="truncate">{b.query}</span>
                  </span>
                );
              })}
            </div>
          )}

          {/* hover on the ruler: where a click would jump to */}
          <div ref={hoverRef} className="pointer-events-none absolute top-1 bottom-0 left-3 z-20 -ml-px w-px bg-foreground/35 opacity-0 transition-opacity duration-100" aria-hidden>
            <span ref={hoverTimeRef} className="absolute -top-0.5 left-1.5 rounded bg-popover px-1 py-px text-[10px] leading-none text-popover-foreground tabular-nums shadow ring-1 ring-foreground/10" />
          </div>

          {/* playhead: a white line with a round knob */}
          <div ref={headRef} className="pointer-events-none absolute top-1 bottom-0 left-3 z-30 -ml-px w-0.5 rounded-full bg-foreground" aria-hidden>
            <span className="absolute -top-0.5 left-1/2 size-3 -translate-x-1/2 rounded-full bg-foreground shadow" />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The timeline's +: a new slide after the last clip. Describe it and the AI designs it (the usual slide generation),
 * let the AI suggest the story's next slide, or duplicate the last clip.
 */
function AddSlide({ onGenerate, onAddShot, onDuplicate }: { onGenerate: (prompt?: string) => void; onAddShot?: (description: string) => void; onDuplicate: () => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  // what the + adds: a designed slide, or an AI shot (a picture / clip made with the AI film tools)
  const [kind, setKind] = useState<"slide" | "shot">("slide");
  const go = (prompt?: string) => {
    setOpen(false);
    setText("");
    if (kind === "shot" && prompt && onAddShot) onAddShot(prompt);
    else onGenerate(prompt);
  };
  const shot = kind === "shot" && !!onAddShot;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Add a slide"
          title="Add a slide"
          className="flex size-10 items-center justify-center rounded-full bg-muted text-foreground transition-colors hover:bg-muted-foreground/25 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <Plus className="size-5" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="flex w-80 flex-col gap-2.5 p-3">
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) go(text.trim());
          }}
        >
          {onAddShot && (
            <div role="radiogroup" aria-label="What to add" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-0.5 text-xs">
              {(
                [
                  ["slide", "Slide", Sparkles],
                  ["shot", "AI shot", Clapperboard],
                ] as const
              ).map(([k, label, Icon]) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={kind === k}
                  onClick={() => setKind(k)}
                  className={cn(
                    "flex items-center justify-center gap-1.5 rounded-md py-1 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    kind === k ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon className="size-3.5" /> {label}
                </button>
              ))}
            </div>
          )}
          <label htmlFor="pm-add-slide" className="text-sm font-medium">
            {shot ? "New AI shot" : "New slide"}
          </label>
          <Textarea
            id="pm-add-slide"
            autoFocus
            value={text}
            maxLength={2000}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // Enter generates, Shift+Enter is a new line
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (text.trim()) go(text.trim());
              }
            }}
            placeholder={shot ? "What we see, e.g. “@Zephyr walks along a coral reef at sunrise”" : "Describe it, e.g. “Compare our three pricing plans”"}
            className="max-h-40 min-h-16 resize-none text-sm"
          />
          <Button type="submit" size="sm" disabled={shot ? text.trim().length < 3 : !text.trim()}>
            {shot ? (
              <>
                <Clapperboard /> Add AI shot
              </>
            ) : (
              <>
                <Sparkles /> Generate slide
              </>
            )}
          </Button>
          {shot && <p className="text-[11px] leading-snug text-muted-foreground">Nothing is made or charged yet: you make its picture and clip in the shot&apos;s panel. @Name brings in a saved character.</p>}
        </form>
        <div className={cn("flex flex-col gap-0.5 border-t pt-2", shot && "hidden")}>
          <Button variant="ghost" size="sm" className="justify-start" onClick={() => go()} title="The AI writes the next slide of the story">
            <Lightbulb /> Suggest the next slide
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="justify-start"
            onClick={() => {
              setOpen(false);
              onDuplicate();
            }}
          >
            <Copy /> Duplicate the last clip
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
