import { useEffect, useMemo, useRef, useState } from "react";
import { useTheme } from "next-themes";
import {
  ArrowRight,
  ChartColumn,
  Clapperboard,
  Film,
  GraduationCap,
  House,
  LayoutGrid,
  Lightbulb,
  Loader2,
  LogOut,
  Moon,
  Plus,
  Rocket,
  Search,
  Smartphone,
  Sparkles,
  ShieldCheck,
  Sun,
  Trash2,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { PanelShell } from "@/components/studio/tool-rail";
import { api, type Registry } from "@/lib/api";
import type { Session } from "@/lib/auth";
import { cn } from "@/lib/utils";
import type { FilmKind } from "@backend/lib/film/types";
import { NewChooser, filmKindOf } from "./make-kind";
import { TEMPLATES, type StartOptions, type TemplateId } from "@backend/lib/start-options";
import type { Category } from "@backend/runtime/types";

/** What the home rail can hand to the app: open a video, start one, open the videos page or the library on a search. */
export interface HomeRailActions {
  onOpenProject: (id: string) => void;
  onStart: (start: { prompt: string; options?: StartOptions }) => void;
  onSearchLibrary: (query: string) => void;
  /** a new slide video (the studio's start screen) */
  onNewVideo: () => void;
  onOpenVideos: () => void;
  /** open the Bin page (deleted videos, kept 30 days) */
  onOpenBin: () => void;
  /** go to /templates (home with the templates panel open) */
  onOpenTemplates: () => void;
  /** open the Characters page (reusable characters); without it the rail has no Characters button */
  onOpenCharacters?: () => void;
  /** a new AI picture or AI video; when given, "New" first asks which of the three to make (slides, image, video) */
  onNewAi?: (kind: FilmKind) => void;
}

type HomePanel = "library" | "templates";
/** rail items: Videos and Bin are pages of their own (like the full Library), the others open a quick panel */
type RailItem = HomePanel | "videos" | "bin" | "characters";

const ITEMS: { id: RailItem; label: string; icon: LucideIcon }[] = [
  { id: "videos", label: "Videos", icon: Film },
  { id: "library", label: "Library", icon: LayoutGrid },
  { id: "templates", label: "Templates", icon: Sparkles },
  { id: "characters", label: "Characters", icon: UsersRound },
  { id: "bin", label: "Bin", icon: Trash2 },
];

// same look as the studio's tool rail
const RAIL_BUTTON =
  "flex h-14 w-[58px] flex-col items-center justify-center gap-1 rounded-lg text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/**
 * The left side nav of Home, Videos and Library, built like the video studio's: icon buttons with a label, each opening
 * a panel beside the rail (one at a time, Esc closes it); Home, Videos and Video studio navigate, New asks what to make
 * (slides, an image or a video). AI pictures and videos have no page of their own: they're on Home and the Videos page.
 */
export function HomeRail({
  page,
  session,
  actions,
  onHome,
  onStudio,
  onSignOut,
}: {
  /** the page the rail sits beside: Home, Videos, Library, an open AI picture set or AI video (part of Home), or the Studio's start screen */
  page: "home" | "videos" | "library" | "templates" | "studio" | "bin" | "characters" | "films";
  session: Session;
  actions: HomeRailActions;
  onHome: () => void;
  onStudio: () => void;
  onSignOut: () => void;
}) {
  // /templates is the templates panel open (over home); any other page starts with the panels closed
  const [panel, setPanelState] = useState<HomePanel | null>(page === "templates" ? "templates" : null);
  const [lastPage, setLastPage] = useState(page);
  if (page !== lastPage) {
    setLastPage(page);
    setPanelState(page === "templates" ? "templates" : null);
  }
  /** open / close a panel: the templates panel has its own route (/templates), so it opens and closes by navigating */
  const setPanel = (next: HomePanel | null) => {
    if (next === "templates" && page !== "templates") actions.onOpenTemplates();
    else if (next !== "templates" && page === "templates") {
      onHome();
      if (next) setPanelState(next);
    } else setPanelState(next);
  };
  const { resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme === "dark";
  // "New": slides, an image or a video?
  const [choosing, setChoosing] = useState(false);
  const onNewAi = actions.onNewAi;
  const startNew = () => (onNewAi ? setChoosing(true) : actions.onNewVideo());
  // an open AI picture set or film belongs to Home
  const atHome = (page === "home" || page === "films") && !panel;

  useEffect(() => {
    if (!panel) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && (page === "templates" ? onHome() : setPanelState(null));
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panel, page, onHome]);

  const view: Record<HomePanel, { title: string; subtitle?: string; body: React.ReactNode }> = {
    library: { title: "Library", subtitle: "components", body: <LibraryPanel onSearch={actions.onSearchLibrary} /> },
    templates: { title: "Templates", subtitle: "start a video", body: <TemplatesPanel onStart={actions.onStart} /> },
  };

  return (
    <>
      <nav aria-label="Tools" className="hidden w-[68px] shrink-0 flex-col items-center gap-2 border-r bg-sidebar py-3 md:flex">
        <span className="mb-3 flex size-9 items-center justify-center rounded-lg bg-primary text-primary-foreground" title="Prompt Motion">
          <Clapperboard className="size-4" />
        </span>
        <button
          type="button"
          aria-current={atHome ? "page" : undefined}
          onClick={() => (page === "home" ? setPanelState(null) : onHome())}
          className={cn(RAIL_BUTTON, atHome && "bg-accent font-medium text-foreground")}
        >
          <House className={cn("size-5", atHome && "text-primary")} />
          Home
        </button>
        {ITEMS.filter(({ id }) => id !== "characters" || actions.onOpenCharacters).map(({ id, label, icon: Icon }) => {
          // Videos and (on the Library page) Library are pages: on their own page they just close any open panel
          const current = (page === "library" && id === "library") || (page === "videos" && id === "videos") || (page === "bin" && id === "bin") || (page === "characters" && id === "characters");
          const on = current ? !panel : panel === id;
          const open = () => {
            if (current) setPanel(null);
            else if (id === "videos") actions.onOpenVideos();
            else if (id === "bin") actions.onOpenBin();
            else if (id === "characters") actions.onOpenCharacters?.();
            else if (id === "library") actions.onSearchLibrary("");
            else setPanel(on ? null : id);
          };
          return (
            <button
              key={id}
              type="button"
              aria-pressed={current ? undefined : on}
              aria-current={current && on ? "page" : undefined}
              onClick={open}
              className={cn(RAIL_BUTTON, on && "bg-accent font-medium text-foreground")}
            >
              <Icon className={cn("size-5", on && "text-primary")} />
              {label}
            </button>
          );
        })}
        <button
          type="button"
          onClick={onStudio}
          aria-current={page === "studio" && !panel ? "page" : undefined}
          className={cn(RAIL_BUTTON, page === "studio" && !panel && "bg-accent font-medium text-foreground")}
          title="Open the video studio"
        >
          <Clapperboard className={cn("size-5", page === "studio" && !panel && "text-primary")} />
          Studio
        </button>

        <div className="mt-auto flex flex-col items-center gap-2">
          <button type="button" onClick={startNew} className={RAIL_BUTTON} title="New: slides, an image or a video">
            <Plus className="size-5" />
            New
          </button>
          <button type="button" onClick={() => setTheme(dark ? "light" : "dark")} className={RAIL_BUTTON} title={dark ? "Light mode" : "Dark mode"}>
            {dark ? <Sun className="size-5" /> : <Moon className="size-5" />}
            Theme
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`Account: ${session.name}`}
                className="mt-1 flex size-10 items-center justify-center rounded-full border bg-muted text-xs font-medium text-foreground transition-colors duration-150 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {initialsOf(session.name)}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="end" className="w-56">
              <DropdownMenuLabel className="flex flex-col">
                <span className="truncate text-sm">{session.name}</span>
                <span className="truncate text-xs font-normal text-muted-foreground">{session.email}</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <a href="/admin">
                  <ShieldCheck /> Admin console
                </a>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onSignOut}>
                <LogOut /> Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </nav>

      {onNewAi && <NewChooser open={choosing} onOpenChange={setChoosing} onPick={(k) => (k === "slides" ? actions.onNewVideo() : onNewAi(filmKindOf(k)))} />}
      {panel && (
        <div className="hidden md:flex">
          <PanelShell title={view[panel].title} subtitle={view[panel].subtitle} onClose={() => setPanel(null)}>
            {view[panel].body}
          </PanelShell>
        </div>
      )}
    </>
  );
}

const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

// ───────────────────────── panels ─────────────────────────

const CATEGORY_LABEL: Record<Category, string> = {
  card: "Cards",
  text: "Text effects",
  entrance: "Entrances",
  list: "Lists",
  number: "Counters",
  chart: "Charts",
  background: "Backgrounds",
  decor: "Decorations",
  transition: "Transitions",
  scene: "Scenes",
};
const POPULAR = ["typewriter", "glow", "particles", "count up", "glitch", "aurora"];

function LibraryPanel({ onSearch }: { onSearch: (query: string) => void }) {
  const [registry, setRegistry] = useState<Registry | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    let alive = true;
    api
      .registry()
      .then((r) => alive && setRegistry(r))
      .catch((e) => toast.error(`Could not load the library: ${e.message}`));
    return () => {
      alive = false;
    };
  }, []);
  const counts = useMemo(() => {
    const m = new Map<Category, number>();
    registry?.components.forEach((c) => m.set(c.category, (m.get(c.category) ?? 0) + 1));
    return m;
  }, [registry]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <form
        className="border-b p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim()) onSearch(query.trim());
        }}
      >
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search components" placeholder="Search components, press Enter" value={query} onChange={(e) => setQuery(e.target.value)} className="h-8 pl-8 text-sm" />
        </div>
        <div className="mt-2 flex flex-wrap gap-1">
          {POPULAR.map((p) => (
            <button key={p} type="button" onClick={() => onSearch(p)} className="rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:bg-accent hover:text-foreground">
              {p}
            </button>
          ))}
        </div>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto p-2 [scrollbar-width:thin]">
        <p className="px-3 pt-1 pb-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Categories</p>
        {!registry ? (
          <p className="flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {(Object.keys(CATEGORY_LABEL) as Category[])
              .filter((c) => counts.get(c))
              .map((c) => (
                <li key={c}>
                  <button
                    onClick={() => onSearch(CATEGORY_LABEL[c])}
                    className="group flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <span className="flex-1 truncate group-hover:text-primary">{CATEGORY_LABEL[c]}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{counts.get(c)}</span>
                  </button>
                </li>
              ))}
          </ul>
        )}
      </div>
      <div className="border-t p-3">
        <Button variant="outline" size="sm" className="w-full" onClick={() => onSearch("")}>
          Open the full library <ArrowRight />
        </Button>
      </div>
    </div>
  );
}

const TEMPLATE_ICON: Record<TemplateId, LucideIcon> = { lesson: GraduationCap, explainer: Lightbulb, launch: Rocket, reel: Smartphone, report: ChartColumn };

function TemplatesPanel({ onStart }: { onStart: (start: { prompt: string; options?: StartOptions }) => void }) {
  const [open, setOpen] = useState<TemplateId | null>(null);
  const [prompt, setPrompt] = useState("");
  const boxRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (open) boxRef.current?.focus();
  }, [open]);
  const start = (id: TemplateId) => {
    if (prompt.trim().length < 3) return;
    onStart({ prompt: prompt.trim(), options: { template: id } });
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2 [scrollbar-width:thin]">
      <p className="px-3 pt-1 pb-2 text-xs text-muted-foreground">Pick a kind of video, describe it, and the AI director plans the slides.</p>
      <ul className="flex flex-col gap-1">
        {TEMPLATES.map((t) => {
          const Icon = TEMPLATE_ICON[t.id];
          const on = open === t.id;
          return (
            <li key={t.id} className={cn("rounded-lg border border-transparent transition-colors", on && "border-border bg-accent/40")}>
              <button
                aria-expanded={on}
                onClick={() => {
                  setOpen(on ? null : t.id);
                  setPrompt("");
                }}
                className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <span className={cn("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-muted", on && "bg-primary/15 text-primary")}>
                  <Icon className="size-4" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{t.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t.description} · {t.slides} slides
                  </span>
                </span>
              </button>
              {on && (
                <form
                  className="flex flex-col gap-2 px-3 pb-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    start(t.id);
                  }}
                >
                  <Textarea
                    ref={boxRef}
                    rows={3}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        start(t.id);
                      }
                    }}
                    placeholder={t.placeholder}
                    aria-label={`What is your ${t.name.toLowerCase()} about?`}
                    className="min-h-0 resize-none text-sm"
                  />
                  <Button type="submit" size="sm" disabled={prompt.trim().length < 3}>
                    <Sparkles /> Plan my video
                  </Button>
                </form>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
