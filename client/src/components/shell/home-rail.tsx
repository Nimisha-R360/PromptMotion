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
  Sun,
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
import type { ProjectSummary } from "@backend/lib/types";
import { TEMPLATES, type StartOptions, type TemplateId } from "@backend/lib/start-options";
import type { Category } from "@backend/runtime/types";

/** What the home rail can hand to the app: open a video, start one, or open the library on a search. */
export interface HomeRailActions {
  onOpenProject: (id: string) => void;
  onStart: (start: { prompt: string; options?: StartOptions }) => void;
  onSearchLibrary: (query: string) => void;
  onNewVideo: () => void;
}

type HomePanel = "videos" | "library" | "templates";

const ITEMS: { id: HomePanel; label: string; icon: LucideIcon }[] = [
  { id: "videos", label: "Videos", icon: Film },
  { id: "library", label: "Library", icon: LayoutGrid },
  { id: "templates", label: "Templates", icon: Sparkles },
];

// same look as the studio's tool rail
const RAIL_BUTTON =
  "flex h-14 w-[58px] flex-col items-center justify-center gap-1 rounded-lg text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/**
 * The left side nav of Home and Library, built like the video studio's: icon buttons with a label, each opening a panel
 * beside the rail (one at a time, Esc closes it); Home and Video studio navigate, New starts a video.
 */
export function HomeRail({
  page,
  session,
  actions,
  onHome,
  onStudio,
  onSignOut,
}: {
  /** the page the rail sits beside: Home, Library, or the Studio's start screen */
  page: "home" | "library" | "studio";
  session: Session;
  actions: HomeRailActions;
  onHome: () => void;
  onStudio: () => void;
  onSignOut: () => void;
}) {
  const [panel, setPanel] = useState<HomePanel | null>(null);
  // a new page starts with the panels closed
  const [lastPage, setLastPage] = useState(page);
  if (page !== lastPage) {
    setLastPage(page);
    setPanel(null);
  }
  const { resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme === "dark";

  useEffect(() => {
    if (!panel) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPanel(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panel]);

  const view: Record<HomePanel, { title: string; subtitle?: string; body: React.ReactNode }> = {
    videos: { title: "Your videos", body: <VideosPanel onOpen={actions.onOpenProject} onNew={actions.onNewVideo} /> },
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
          aria-current={page === "home" && !panel ? "page" : undefined}
          onClick={() => (page === "home" ? setPanel(null) : onHome())}
          className={cn(RAIL_BUTTON, page === "home" && !panel && "bg-accent font-medium text-foreground")}
        >
          <House className={cn("size-5", page === "home" && !panel && "text-primary")} />
          Home
        </button>
        {ITEMS.map(({ id, label, icon: Icon }) => {
          // on the Library page, Library is the page itself (no quick panel): it just closes any open panel
          const current = page === "library" && id === "library";
          const on = current ? !panel : panel === id;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={current ? undefined : on}
              aria-current={current && on ? "page" : undefined}
              onClick={() => (id === "library" && !current ? actions.onSearchLibrary("") : setPanel(current || on ? null : id))}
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
          <button type="button" onClick={actions.onNewVideo} className={RAIL_BUTTON} title="New video">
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
              <DropdownMenuItem onSelect={onSignOut}>
                <LogOut /> Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </nav>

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

function VideosPanel({ onOpen, onNew }: { onOpen: (id: string) => void; onNew: () => void }) {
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

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-2 border-b p-3">
        <Button size="sm" onClick={onNew}>
          <Plus /> New video
        </Button>
        {!!items?.length && (
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label="Search your videos" placeholder="Search your videos…" value={query} onChange={(e) => setQuery(e.target.value)} className="h-8 pl-8 text-sm" />
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2 [scrollbar-width:thin]">
        {error ? (
          <p className="p-3 text-sm text-muted-foreground">Couldn&apos;t load your videos. Try again in a moment.</p>
        ) : !items ? (
          <p className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </p>
        ) : !items.length ? (
          <p className="p-3 text-sm text-muted-foreground">No videos yet. Start one with New video or a template.</p>
        ) : !shown.length ? (
          <p className="p-3 text-sm text-muted-foreground">No videos match “{query}”.</p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {shown.map((p) => (
              <li key={p.id}>
                <button
                  onClick={() => onOpen(p.id)}
                  className="group flex w-full flex-col gap-1 rounded-lg px-3 py-2 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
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
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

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
