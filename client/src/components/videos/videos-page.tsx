import { useEffect, useRef, useState } from "react";
import { ArrowRight, Film, Loader2, Plus, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useEntrance } from "@/components/auth/motion";
import { AiList } from "@/components/home/ai-work";
import { KindSwitch, filmKindOf, type MakeKind } from "@/components/shell/make-kind";
import type { ProjectSummary } from "@backend/lib/types";
import type { FilmKind } from "@backend/lib/film/types";

/** the page's New button for each kind */
const NEW_LABEL: Record<MakeKind, string> = { slides: "New video", image: "New picture", video: "New AI video" };
const AI_SUBTITLE: Record<Exclude<MakeKind, "slides">, string> = {
  image: "Pictures the team made with AI · open one to continue it in its chat",
  video: "AI videos the team made · open one to continue it in its chat",
};

/**
 * The Videos page (left rail → Videos, /videos): the user's videos in a grid, each one playing while it is hovered
 * or focused. Click opens the video in the studio.
 * With the AI handlers, a switch (Slides · Image · Video, shared with Home and the studio) shows the team's AI pictures
 * or AI videos instead; they open in their chat.
 */
export function VideosPage({
  kind = "slides",
  onKindChange,
  onOpenProject,
  onNewVideo,
  onOpenAi,
  onNewAi,
}: {
  kind?: MakeKind;
  onKindChange?: (kind: MakeKind) => void;
  onOpenProject: (id: string) => void;
  onNewVideo: () => void;
  onOpenAi?: (id: string) => void;
  onNewAi?: (kind: FilmKind) => void;
}) {
  const ai = onKindChange && onOpenAi && onNewAi ? { onKindChange, onOpenAi, onNewAi } : null;
  const shownKind: MakeKind = ai ? kind : "slides";
  const rootRef = useRef<HTMLDivElement>(null);
  // the AI lists fade in (data-enter)
  useEntrance(rootRef, [shownKind]);
  const [items, setItems] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");
  useEffect(() => {
    let alive = true;
    api
      .projects()
      .then((r) => alive && setItems(r.data))
      .catch(() => alive && setError(true));
    return () => {
      alive = false;
    };
  }, []);
  const q = query.trim().toLowerCase();
  const shown = (items ?? []).filter((p) => !q || p.title.toLowerCase().includes(q));
  const finished = (items ?? []).filter((p) => p.stage === "complete").length;
  const slides = shownKind === "slides";
  const onNew = () => (ai && !slides ? ai.onNewAi(filmKindOf(shownKind)) : onNewVideo());

  return (
    <div ref={rootRef} className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 py-8 sm:px-8 sm:py-10 [&_svg]:[stroke-width:1.5]">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col items-start gap-4">
          {ai && (
            <KindSwitch
              value={shownKind}
              onChange={(k) => {
                ai.onKindChange(k);
                setQuery("");
              }}
            />
          )}
          <div>
            <h1 className="text-[28px] leading-tight font-medium">Videos</h1>
            <p className="mt-1 h-5 text-sm text-muted-foreground tabular-nums">
              {!slides ? AI_SUBTITLE[shownKind] : items ? `${items.length} ${items.length === 1 ? "video" : "videos"} · ${finished} finished · hover a video to play it` : ""}
            </p>
          </div>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          {slides && !!items?.length && (
            <div className="relative flex-1 sm:w-64 sm:flex-none">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input aria-label="Search your videos" placeholder="Search your videos" value={query} onChange={(e) => setQuery(e.target.value)} className="h-9 pl-8" />
              {query && (
                <button aria-label="Clear search" onClick={() => setQuery("")} className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                  <X className="size-4" />
                </button>
              )}
            </div>
          )}
          <Button onClick={onNew}>
            <Plus /> {NEW_LABEL[shownKind]}
          </Button>
        </div>
      </header>

      {ai && !slides ? (
        <AiList key={shownKind} kind={filmKindOf(shownKind)} onOpen={ai.onOpenAi} wide />
      ) : error ? (
        <p className="py-16 text-center text-sm text-muted-foreground">Couldn&apos;t load your videos. Try again in a moment.</p>
      ) : !items ? (
        <p className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Loading…
        </p>
      ) : !items.length ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-16 text-center">
          <Film className="size-6 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">No videos yet. Start one with New video or a template.</p>
          <Button variant="outline" size="sm" onClick={onNewVideo}>
            <Plus /> New video
          </Button>
        </div>
      ) : !shown.length ? (
        <p className="py-16 text-center text-sm text-muted-foreground">No videos match “{query}”.</p>
      ) : (
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {shown.map((p) => (
            <li key={p.id} className="rounded-xl border bg-card">
              <VideoTile project={p} onOpen={onOpenProject} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ───────────────────────── one video ─────────────────────────

const STAGE_LABEL: Record<ProjectSummary["stage"], string> = { outline: "Draft", outline_review: "Outline", designing: "In progress", complete: "Finished" };
const STAGE_TONE: Record<ProjectSummary["stage"], string> = {
  outline: "bg-muted-foreground/60",
  outline_review: "bg-amber-500",
  designing: "bg-sky-500",
  complete: "bg-emerald-500",
};

function ago(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** a video has something to play once its slides are being designed */
const hasPreview = (p: ProjectSummary) => p.stage === "designing" || p.stage === "complete";
/** where the still frame sits before the video plays (past the first entrance animations) */
const POSTER_AT = 1.2;

/**
 * One of the user's videos as a tile: the video itself (the same player the studio uses), held on a still frame and
 * playing only while the tile is hovered or focused. Click opens the video.
 *
 * The player only exists while the tile is on (or near) the screen, and runs in the player's bare mode (no controls,
 * no WebGL — see runtime/index.ts). It is sandboxed without same-origin access: it can't reach the app, and the
 * browser keeps its voiceover silent (a hover is not a click) — a preview never starts talking.
 */
function VideoTile({ project: p, onOpen }: { project: ProjectSummary; onOpen: (id: string) => void }) {
  const tile = useRef<HTMLButtonElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  // on (or near) the screen
  const [near, setNear] = useState(false);
  const [ready, setReady] = useState(false);
  // the page loaded but no player started (nothing designed yet): show the placeholder instead of a spinner
  const [empty, setEmpty] = useState(false);
  const readyRef = useRef(false);
  const active = useRef(false);
  const playable = hasPreview(p);
  const send = (msg: { type: string; t?: number }) => frame.current?.contentWindow?.postMessage(msg, "*");
  const onLoad = () => window.setTimeout(() => setEmpty((was) => was || !readyRef.current), 1500);

  useEffect(() => {
    const el = tile.current;
    if (!el || !playable) return;
    const io = new IntersectionObserver(
      ([e]) => {
        setNear(e.isIntersecting);
        // scrolled far away: the player is dropped, and starts fresh when the tile comes back
        if (!e.isIntersecting) {
          readyRef.current = false;
          setReady(false);
          setEmpty(false);
        }
      },
      { rootMargin: "300px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [playable]);

  // the player is in the page only while the tile is on (or near) the screen
  const mounted = near && playable;

  useEffect(() => {
    if (!mounted) return;
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || (e.data as { type?: string } | null)?.type !== "pm:ready") return;
      readyRef.current = true;
      setReady(true);
      setEmpty(false);
      // the player starts on its own: hold it on a still frame unless the tile is hovered right now
      if (!active.current) {
        send({ type: "pm:pause" });
        send({ type: "pm:seek", t: POSTER_AT });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [mounted]);

  const play = () => {
    active.current = true;
    if (readyRef.current) send({ type: "pm:play" });
  };
  const pause = () => {
    active.current = false;
    if (readyRef.current) send({ type: "pm:pause" });
  };

  return (
    <button
      ref={tile}
      onClick={() => onOpen(p.id)}
      onPointerEnter={play}
      onPointerLeave={pause}
      onFocus={play}
      onBlur={pause}
      className="group flex w-full flex-col gap-2 rounded-lg p-2 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <span className="relative block aspect-video w-full overflow-hidden rounded-md border bg-muted">
        {mounted && (
          <iframe
            ref={frame}
            title={`${p.title} preview`}
            src={`/api/projects/${p.id}/preview?scope=all&bare=1&v=${encodeURIComponent(p.updatedAt + p.theme)}`}
            sandbox="allow-scripts"
            onLoad={onLoad}
            tabIndex={-1}
            aria-hidden
            className={cn("pointer-events-none absolute inset-0 size-full border-0 transition-opacity duration-300", ready ? "opacity-100" : "opacity-0")}
          />
        )}
        {!ready && (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-xs text-muted-foreground">
            {playable && !empty ? <Loader2 className="size-4 animate-spin" /> : <Film className="size-5" />}
            {(!playable || empty) && "No slides designed yet"}
          </span>
        )}
      </span>
      <span className="flex flex-col gap-1 px-1">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium group-hover:text-primary">{p.title}</span>
          <ArrowRight className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
        </span>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className={cn("size-1.5 rounded-full", STAGE_TONE[p.stage])} aria-hidden />
          {STAGE_LABEL[p.stage]}
          <span aria-hidden>·</span>
          {p.approvedCount}/{p.slideCount} slides
          <span aria-hidden>·</span>
          {ago(p.updatedAt)}
        </span>
      </span>
    </button>
  );
}
