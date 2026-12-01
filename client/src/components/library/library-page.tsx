import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  Clock,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  FileCode2,
  LayoutGrid,
  List,
  Loader2,
  Maximize2,
  PanelLeft,
  RotateCcw,
  Search,
  Star,
  Wand2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api, type Registry } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { ComponentMeta } from "@backend/runtime/registry";
import type { Category, Framework } from "@backend/runtime/types";
import { FrameworkDot } from "@/components/studio/library-panel";
import { useEntrance } from "@/components/auth/motion";
import { loadSource, usageSnippet, type ComponentSource } from "./component-source";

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
const CATEGORY_INFO: Record<Category, string> = {
  card: "Self-contained content blocks — bento grids, pricing, feature and profile cards — placed on card slides.",
  text: "Animated headlines and copy: typewriters, scrambles, gradients, glitches and reveals.",
  entrance: "How body content arrives on a slide: fades, slides, blurs and springs.",
  list: "Bullet and step lists that animate item by item.",
  number: "Count-ups and animated figures for stats slides.",
  chart: "Animated bar, line and progress charts for data slides.",
  background: "Full-frame backdrops: gradients, shaders, particles and grids.",
  decor: "Accents layered on a slide: shapes, glows, icons and ornaments.",
  transition: "How one slide hands over to the next.",
  scene: "Full-frame UI scenes and mockups for showcase slides.",
};
const CATEGORIES = Object.keys(CATEGORY_LABEL) as Category[];
/** components listed per sidebar group / per page before "show more" (the library has 1,000+) */
const NAV_LIMIT = 40;
const PAGE = 48;
const RECENT_MAX = 8;
const DESKTOP_NAV = "(min-width: 1280px)";

type View = { kind: "overview" } | { kind: "category"; category: Category } | { kind: "component"; id: string };

// ── per-viewer conveniences (this browser only; the page works without them)
const store = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage blocked: kept for this visit only */
    }
  },
};
const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/** Every modular animation component, organised like a UI-library documentation site: sidebar → category → component. */
export function LibraryPage({ onUseInStudio, initialQuery = "" }: { onUseInStudio: () => void; /** search to open with (e.g. from the home page) */ initialQuery?: string }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [registry, setRegistry] = useState<Registry | null>(null);
  const [query, setQuery] = useState(initialQuery);
  const [engine, setEngine] = useState<Framework | "all">("all");
  const [view, setView] = useState<View>({ kind: "overview" });
  const [drawer, setDrawer] = useState(false);
  const [sidebar, setSidebar] = useState(() => store.get("pm-library-sidebar", true));
  const [palette, setPalette] = useState(false);
  const [favorites, setFavorites] = useState<string[]>(() => store.get("pm-library-favorites", []));
  const [recent, setRecent] = useState<string[]>(() => store.get("pm-library-recent", []));
  useEntrance(rootRef, []);

  useEffect(() => {
    api
      .registry()
      .then(setRegistry)
      .catch((e) => toast.error(`Could not load the library: ${e.message}`));
  }, []);

  // ⌘K / Ctrl+K or "/" opens the search palette
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !isTyping(e.target))) {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const all = useMemo(() => registry?.components ?? [], [registry]);
  const byId = useMemo(() => new Map(all.map((c) => [c.id, c])), [all]);
  const engineName = useCallback((fw: Framework) => registry?.frameworks.find((f) => f.id === fw)?.name.replace(" (Framer)", "") ?? fw, [registry]);
  const q = query.trim().toLowerCase();
  const byEngine = useMemo(() => all.filter((c) => engine === "all" || c.framework === engine), [all, engine]);
  const matches = useMemo(() => (q ? byEngine.filter((c) => haystack(c).includes(q)) : byEngine), [byEngine, q]);
  const groups = useMemo(() => {
    const m = new Map<Category, ComponentMeta[]>();
    matches.forEach((c) => m.set(c.category, [...(m.get(c.category) ?? []), c]));
    return CATEGORIES.filter((c) => m.get(c)?.length).map((c) => ({ category: c, items: m.get(c)! }));
  }, [matches]);
  const selected = view.kind === "component" ? (byId.get(view.id) ?? null) : null;
  const favoriteItems = favorites.map((id) => byId.get(id)).filter((c): c is ComponentMeta => !!c);
  const recentItems = recent.map((id) => byId.get(id)).filter((c): c is ComponentMeta => !!c);

  /** open a page: remember viewed components, scroll back to the top, close the drawer */
  const open = (v: View) => {
    setView(v);
    setDrawer(false);
    if (v.kind === "component") {
      const next = [v.id, ...recent.filter((x) => x !== v.id)].slice(0, RECENT_MAX);
      setRecent(next);
      store.set("pm-library-recent", next);
    }
    document.querySelector("main")?.scrollTo({ top: 0 }); // the app shell's scroll area
  };
  const toggleFavorite = (id: string) => {
    const on = !favorites.includes(id);
    const next = on ? [...favorites, id] : favorites.filter((x) => x !== id);
    setFavorites(next);
    store.set("pm-library-favorites", next);
    toast.success(on ? "Added to favourites" : "Removed from favourites", { duration: 1400 });
  };
  /** the sidebar button: collapses the docked sidebar on wide screens, opens the drawer on smaller ones */
  const toggleNav = () => {
    if (window.matchMedia(DESKTOP_NAV).matches) {
      setSidebar((s) => {
        store.set("pm-library-sidebar", !s);
        return !s;
      });
    } else setDrawer(true);
  };

  const crumbs: { label: string; onClick?: () => void }[] = [{ label: "Library", onClick: view.kind === "overview" && !q ? undefined : () => (setQuery(""), open({ kind: "overview" })) }];
  if (view.kind === "category") crumbs.push({ label: CATEGORY_LABEL[view.category] });
  else if (selected) crumbs.push({ label: CATEGORY_LABEL[selected.category], onClick: () => open({ kind: "category", category: selected.category }) }, { label: selected.name });
  else if (q) crumbs.push({ label: "Search" });

  const nav = (
    <LibraryNav
      loading={!registry}
      groups={groups}
      total={byEngine.length}
      query={query}
      onQuery={setQuery}
      engine={engine}
      onEngine={setEngine}
      frameworks={registry?.frameworks ?? []}
      favorites={favoriteItems}
      view={view}
      onOpen={open}
    />
  );

  return (
    <div ref={rootRef} className="flex min-h-full w-full">
      {/* docked sidebar (wide screens), right next to the app navigation */}
      {sidebar && (
        <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 border-r bg-background xl:block" aria-label="Component navigation">
          {nav}
        </aside>
      )}
      {/* drawer (laptops, tablets, phones) */}
      <Sheet open={drawer} onOpenChange={setDrawer}>
        <SheetContent side="left" className="w-[min(20rem,88vw)] gap-0 p-0">
          <SheetTitle className="sr-only">Components</SheetTitle>
          <div className="h-full pt-10">{nav}</div>
        </SheetContent>
      </Sheet>

      <div data-enter className="flex min-w-0 flex-1 flex-col opacity-0">
        {/* sticky top bar */}
        <div className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/70 sm:px-5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8 shrink-0" aria-label="Toggle component navigation" onClick={toggleNav}>
                <PanelLeft />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Components</TooltipContent>
          </Tooltip>
          <Breadcrumb items={crumbs} />
          <button
            onClick={() => setPalette(true)}
            className="ml-auto flex h-8 shrink-0 items-center gap-2 rounded-md border bg-muted/40 px-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:w-60"
            aria-label="Search components"
          >
            <Search className="size-4" />
            <span className="hidden sm:inline">Search components…</span>
            <Kbd className="ml-auto hidden sm:inline-flex">⌘K</Kbd>
          </button>
        </div>

        <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-8 sm:py-8">
          {!registry ? (
            <PageSkeleton />
          ) : view.kind === "component" && selected ? (
            <ComponentPage
              key={selected.id}
              comp={selected}
              engine={engineName(selected.framework)}
              siblings={byEngine.filter((c) => c.category === selected.category)}
              themes={registry.themes}
              favorite={favorites.includes(selected.id)}
              onFavorite={() => toggleFavorite(selected.id)}
              onOpen={open}
              onUseInStudio={onUseInStudio}
            />
          ) : view.kind === "category" ? (
            <CategoryPage
              key={view.category}
              category={view.category}
              items={matches.filter((c) => c.category === view.category)}
              query={query}
              engineName={engineName}
              favorites={favorites}
              onFavorite={toggleFavorite}
              onOpen={open}
            />
          ) : q ? (
            <SearchResults
              key={`${engine}|${q}`}
              query={query}
              items={matches}
              engineName={engineName}
              favorites={favorites}
              onFavorite={toggleFavorite}
              onOpen={open}
              onClear={() => {
                setQuery("");
                setEngine("all");
              }}
            />
          ) : (
            <Overview
              total={all.length}
              byEngine={byEngine}
              registry={registry}
              engineName={engineName}
              recent={recentItems}
              favorites={favoriteItems}
              onClearRecent={() => {
                setRecent([]);
                store.set("pm-library-recent", []);
              }}
              onSearch={() => setPalette(true)}
              onOpen={open}
              onUseInStudio={onUseInStudio}
            />
          )}
        </div>
      </div>

      <SearchPalette
        open={palette}
        onOpenChange={setPalette}
        components={all}
        recent={recentItems}
        favorites={favoriteItems}
        engineName={engineName}
        onOpen={(v) => {
          setPalette(false);
          open(v);
        }}
      />
    </div>
  );
}

const haystack = (c: ComponentMeta) => `${c.name} ${c.id} ${c.description} ${c.uses.join(" ")} ${c.mood.join(" ")} ${CATEGORY_LABEL[c.category]}`.toLowerCase();

// ───────────────────────── search palette (⌘K) ─────────────────────────

function SearchPalette({
  open,
  onOpenChange,
  components,
  recent,
  favorites,
  engineName,
  onOpen,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  components: ComponentMeta[];
  recent: ComponentMeta[];
  favorites: ComponentMeta[];
  engineName: (fw: Framework) => string;
  onOpen: (v: View) => void;
}) {
  const [text, setText] = useState("");
  const t = text.trim().toLowerCase();
  // filtered here (not by cmdk) so 1,000+ items never render at once: best matches first, top 40
  const hits = useMemo(() => {
    if (!t) return [];
    const words = t.split(/\s+/);
    return components
      .map((c) => {
        const name = c.name.toLowerCase();
        const h = haystack(c);
        if (!words.every((w) => h.includes(w))) return null;
        return { c, score: name === t ? 0 : name.startsWith(t) ? 1 : name.includes(t) ? 2 : 3 };
      })
      .filter((x): x is { c: ComponentMeta; score: number } => !!x)
      .sort((a, b) => a.score - b.score || a.c.name.localeCompare(b.c.name))
      .slice(0, 40)
      .map((x) => x.c);
  }, [components, t]);
  const cats = CATEGORIES.filter((c) => !t || CATEGORY_LABEL[c].toLowerCase().includes(t));
  const item = (c: ComponentMeta, prefix: string) => (
    <CommandItem key={`${prefix}${c.id}`} value={`${prefix}${c.id}`} onSelect={() => onOpen({ kind: "component", id: c.id })}>
      <FrameworkDot fw={c.framework} />
      <span className="truncate">{c.name}</span>
      <span className="ml-auto shrink-0 text-xs text-muted-foreground">
        {CATEGORY_LABEL[c.category]} · {engineName(c.framework)}
      </span>
    </CommandItem>
  );
  return (
    <CommandDialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setText("");
      }}
      title="Search the library"
      description="Find a component, category or page"
      className="sm:max-w-xl"
    >
      <Command shouldFilter={false}>
        <CommandInput placeholder="Search 1,000+ components — try “typewriter”, “glow”, “calm”…" value={text} onValueChange={setText} />
        <CommandList className="max-h-[min(60vh,420px)]">
          <CommandEmpty>No components match “{text}”.</CommandEmpty>
          {!t && favorites.length > 0 && <CommandGroup heading="Favourites">{favorites.slice(0, 6).map((c) => item(c, "fav:"))}</CommandGroup>}
          {!t && recent.length > 0 && <CommandGroup heading="Recently viewed">{recent.slice(0, 6).map((c) => item(c, "recent:"))}</CommandGroup>}
          {hits.length > 0 && <CommandGroup heading="Components">{hits.map((c) => item(c, "hit:"))}</CommandGroup>}
          {cats.length > 0 && (
            <CommandGroup heading="Categories">
              {cats.map((c) => (
                <CommandItem key={c} value={`cat:${c}`} onSelect={() => onOpen({ kind: "category", category: c })}>
                  <LayoutGrid />
                  {CATEGORY_LABEL[c]}
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {!t && (
            <CommandGroup heading="Pages">
              <CommandItem value="page:intro" onSelect={() => onOpen({ kind: "overview" })}>
                <BookOpen /> Introduction
              </CommandItem>
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}

// ───────────────────────── sidebar ─────────────────────────

function LibraryNav({
  loading,
  groups,
  total,
  query,
  onQuery,
  engine,
  onEngine,
  frameworks,
  favorites,
  view,
  onOpen,
}: {
  loading: boolean;
  groups: { category: Category; items: ComponentMeta[] }[];
  total: number;
  query: string;
  onQuery: (q: string) => void;
  engine: Framework | "all";
  onEngine: (e: Framework | "all") => void;
  frameworks: Registry["frameworks"];
  favorites: ComponentMeta[];
  view: View;
  onOpen: (v: View) => void;
}) {
  const activeCategory = view.kind === "category" ? view.category : view.kind === "component" ? groups.find((g) => g.items.some((c) => c.id === view.id))?.category : undefined;
  const [expanded, setExpanded] = useState<Set<Category>>(() => new Set(activeCategory ? [activeCategory] : []));
  const [full, setFull] = useState<Set<Category>>(new Set());
  const [lastActive, setLastActive] = useState(activeCategory);
  // opening a page opens its group (the user can still collapse it afterwards)
  if (activeCategory !== lastActive) {
    setLastActive(activeCategory);
    if (activeCategory && !expanded.has(activeCategory)) setExpanded(new Set([...expanded, activeCategory]));
  }
  const searching = !!query.trim();
  const toggle = (c: Category) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(c)) n.delete(c);
      else n.add(c);
      return n;
    });

  return (
    <nav aria-label="Components" className="flex h-full flex-col">
      <div className="flex flex-col gap-2 border-b p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Filter components" placeholder="Filter components…" value={query} onChange={(e) => onQuery(e.target.value)} className="h-9 pl-8 text-sm" />
          {query && (
            <button aria-label="Clear filter" onClick={() => onQuery("")} className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground">
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <Select value={engine} onValueChange={(v) => onEngine(v as Framework | "all")}>
          <SelectTrigger size="sm" className="w-full" aria-label="Animation engine">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All engines</SelectItem>
            {frameworks.map((f) => (
              <SelectItem key={f.id} value={f.id}>
                <FrameworkDot fw={f.id} /> {f.name.replace(" (Framer)", "")}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3 [scrollbar-width:thin]">
        <NavHeading>Getting started</NavHeading>
        <NavLink active={view.kind === "overview" && !searching} onClick={() => (onQuery(""), onOpen({ kind: "overview" }))}>
          <BookOpen className="size-3.5" /> Introduction
        </NavLink>

        {favorites.length > 0 && (
          <>
            <NavHeading className="mt-4">Favourites</NavHeading>
            {favorites.map((c) => (
              <NavLink key={c.id} active={view.kind === "component" && view.id === c.id} onClick={() => onOpen({ kind: "component", id: c.id })}>
                <Star className="size-3.5 fill-amber-400 text-amber-400" />
                <span className="truncate">{c.name}</span>
              </NavLink>
            ))}
          </>
        )}

        <NavHeading className="mt-4 flex items-center justify-between">
          Components <span className="font-normal tabular-nums normal-case">{loading ? "" : total.toLocaleString()}</span>
        </NavHeading>
        {loading ? (
          <div className="flex flex-col gap-2 px-2">
            {Array.from({ length: 9 }).map((_, i) => (
              <Skeleton key={i} className="h-5 w-full" />
            ))}
          </div>
        ) : !groups.length ? (
          <p className="px-2 py-3 text-xs text-muted-foreground">No components match.</p>
        ) : (
          groups.map(({ category, items }) => {
            const isOpen = searching || expanded.has(category);
            const visible = full.has(category) ? items : items.slice(0, NAV_LIMIT);
            return (
              <div key={category} className="mb-0.5">
                <div className="flex items-center">
                  <button
                    aria-label={`${isOpen ? "Collapse" : "Expand"} ${CATEGORY_LABEL[category]}`}
                    aria-expanded={isOpen}
                    onClick={() => toggle(category)}
                    disabled={searching}
                    className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                  >
                    <ChevronRight className={cn("size-3.5 transition-transform duration-200", isOpen && "rotate-90")} />
                  </button>
                  <NavLink active={view.kind === "category" && view.category === category} onClick={() => onOpen({ kind: "category", category })} className="font-medium text-foreground">
                    <span className="flex-1 truncate">{CATEGORY_LABEL[category]}</span>
                    <span className="text-xs font-normal text-muted-foreground tabular-nums">{items.length}</span>
                  </NavLink>
                </div>
                {isOpen && (
                  <ul className="mt-0.5 mb-1.5 ml-[13px] border-l pl-2 animate-in fade-in-0 slide-in-from-top-1 duration-200">
                    {visible.map((c) => (
                      <li key={c.id}>
                        <NavLink active={view.kind === "component" && view.id === c.id} onClick={() => onOpen({ kind: "component", id: c.id })}>
                          <FrameworkDot fw={c.framework} className="size-1.5" />
                          <span className="truncate" title={c.name}>
                            {c.name}
                          </span>
                        </NavLink>
                      </li>
                    ))}
                    {items.length > visible.length && (
                      <li>
                        <button onClick={() => setFull((s) => new Set([...s, category]))} className="px-2 py-1 text-xs text-primary hover:underline">
                          Show all {items.length.toLocaleString()}
                        </button>
                      </li>
                    )}
                  </ul>
                )}
              </div>
            );
          })
        )}
      </div>
    </nav>
  );
}

function NavHeading({ className, children }: { className?: string; children: ReactNode }) {
  return <p className={cn("px-2 pb-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase", className)}>{children}</p>;
}

function NavLink({ active, onClick, className, children }: { active: boolean; onClick: () => void; className?: string; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        className,
        active && "bg-primary/10 font-medium text-primary hover:bg-primary/15 hover:text-primary",
      )}
    >
      {children}
    </button>
  );
}

// ───────────────────────── pages ─────────────────────────

function Breadcrumb({ items }: { items: { label: string; onClick?: () => void }[] }) {
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-sm text-muted-foreground">
      {items.map((it, i) => (
        <span key={i} className={cn("flex min-w-0 items-center gap-1", i < items.length - 1 && "hidden sm:flex")}>
          {i > 0 && <ChevronRight className="size-3.5 shrink-0" />}
          {it.onClick ? (
            <button onClick={it.onClick} className="truncate hover:text-foreground">
              {it.label}
            </button>
          ) : (
            <span className="truncate font-medium text-foreground">{it.label}</span>
          )}
        </span>
      ))}
    </nav>
  );
}

function PageHeader({ title, lead, actions }: { title: ReactNode; lead?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="min-w-0 text-2xl font-semibold tracking-tight break-words sm:text-3xl">{title}</h1>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {lead && <p className="max-w-2xl text-muted-foreground">{lead}</p>}
    </header>
  );
}

function Overview({
  total,
  byEngine,
  registry,
  engineName,
  recent,
  favorites,
  onClearRecent,
  onSearch,
  onOpen,
  onUseInStudio,
}: {
  total: number;
  byEngine: ComponentMeta[];
  registry: Registry;
  engineName: (fw: Framework) => string;
  recent: ComponentMeta[];
  favorites: ComponentMeta[];
  onClearRecent: () => void;
  onSearch: () => void;
  onOpen: (v: View) => void;
  onUseInStudio: () => void;
}) {
  const cats = CATEGORIES.map((c) => ({ category: c, items: byEngine.filter((x) => x.category === c) })).filter((g) => g.items.length);
  const engines = registry.frameworks.map((f) => ({ id: f.id, count: registry.components.filter((c) => c.framework === f.id).length })).filter((e) => e.count);
  return (
    <article>
      <PageHeader
        title="Components"
        lead={`${total.toLocaleString()} modular animation components, grouped by what they do on a slide. Open one to see a live example, how to use it in a slide spec, and its full source.`}
      />
      <div className="mt-5 flex flex-wrap gap-2">
        <Button onClick={onSearch}>
          <Search /> Search components <Kbd className="ml-1 bg-primary-foreground/20 text-primary-foreground">⌘K</Kbd>
        </Button>
        <Button variant="outline" onClick={onUseInStudio}>
          <Wand2 /> Open the studio
        </Button>
      </div>

      {(favorites.length > 0 || recent.length > 0) && (
        <div className="mt-8 grid gap-4 lg:grid-cols-2">
          {favorites.length > 0 && (
            <ShortcutPanel title="Favourites" icon={<Star className="size-4 fill-amber-400 text-amber-400" />} items={favorites} engineName={engineName} onOpen={onOpen} />
          )}
          {recent.length > 0 && (
            <ShortcutPanel
              title="Recently viewed"
              icon={<Clock className="size-4 text-muted-foreground" />}
              items={recent}
              engineName={engineName}
              onOpen={onOpen}
              action={
                <button onClick={onClearRecent} className="text-xs text-muted-foreground hover:text-foreground">
                  Clear
                </button>
              }
            />
          )}
        </div>
      )}

      <Section id="categories" title="Browse by category">
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {cats.map(({ category, items }) => {
            const fws = [...new Set(items.map((c) => c.framework))];
            return (
              <li key={category}>
                <button
                  onClick={() => onOpen({ kind: "category", category })}
                  className="group flex h-full w-full flex-col gap-1.5 rounded-xl border bg-card p-4 text-left transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-lg hover:shadow-primary/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:hover:translate-y-0"
                >
                  <span className="flex items-center gap-2 text-sm font-medium">
                    {CATEGORY_LABEL[category]}
                    <Badge variant="secondary" className="tabular-nums">
                      {items.length}
                    </Badge>
                    <ArrowRight className="ml-auto size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                  </span>
                  <span className="text-xs leading-relaxed text-muted-foreground">{CATEGORY_INFO[category]}</span>
                  <span className="mt-auto flex flex-wrap gap-x-3 gap-y-1 pt-1 text-[11px] text-muted-foreground">
                    {fws.map((fw) => (
                      <span key={fw} className="flex items-center gap-1">
                        <FrameworkDot fw={fw} className="size-1.5" /> {engineName(fw)}
                      </span>
                    ))}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </Section>

      <div className="grid gap-x-8 lg:grid-cols-[3fr_2fr]">
        <Section id="usage" title="Usage">
          <p className="mb-3 text-sm text-muted-foreground">
            Components are referenced by id from a slide spec. The designer agent picks them for you, or name one in the studio chat (“use a typewriter effect for the title”).
          </p>
          <CodeBlock title="slide-spec.json" code={`{\n  "layout": "title-bullets",\n  "animations": {\n    "title": "remotion.text.typewriter",\n    "background": "anime.bg.particles"\n  }\n}`} />
        </Section>
        <Section id="engines" title="Animation engines">
          <div className="overflow-hidden rounded-lg border">
            <table className="w-full text-sm">
              <tbody>
                {engines.map((e) => (
                  <tr key={e.id} className="border-t first:border-t-0">
                    <td className="px-4 py-2">
                      <span className="flex items-center gap-2">
                        <FrameworkDot fw={e.id} /> {engineName(e.id)}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right text-muted-foreground tabular-nums">{e.count.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      </div>
    </article>
  );
}

function ShortcutPanel({
  title,
  icon,
  items,
  engineName,
  onOpen,
  action,
}: {
  title: string;
  icon: ReactNode;
  items: ComponentMeta[];
  engineName: (fw: Framework) => string;
  onOpen: (v: View) => void;
  action?: ReactNode;
}) {
  return (
    <section className="rounded-xl border p-4">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-medium">
        {icon} {title}
        <span className="ml-auto">{action}</span>
      </h2>
      <div className="flex flex-wrap gap-1.5">
        {items.map((c) => (
          <button
            key={c.id}
            onClick={() => onOpen({ kind: "component", id: c.id })}
            title={`${CATEGORY_LABEL[c.category]} · ${engineName(c.framework)}`}
            className="flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors hover:border-primary/40 hover:bg-accent"
          >
            <FrameworkDot fw={c.framework} className="size-1.5" />
            <span className="truncate">{c.name}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

type Sort = "default" | "az" | "engine";

function CategoryPage({
  category,
  items,
  query,
  engineName,
  favorites,
  onFavorite,
  onOpen,
}: {
  category: Category;
  items: ComponentMeta[];
  query: string;
  engineName: (fw: Framework) => string;
  favorites: string[];
  onFavorite: (id: string) => void;
  onOpen: (v: View) => void;
}) {
  const [layout, setLayout] = useState<"list" | "grid">(() => store.get("pm-library-layout", "list"));
  const [sort, setSort] = useState<Sort>("default");
  const [fw, setFw] = useState<Framework | null>(null);
  const [mood, setMood] = useState<string | null>(null);
  const engines = [...new Set(items.map((c) => c.framework))];
  const moods = useMemo(() => {
    const m = new Map<string, number>();
    items.forEach((c) => c.mood.forEach((x) => m.set(x, (m.get(x) ?? 0) + 1)));
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([x]) => x);
  }, [items]);
  const shown = useMemo(() => {
    const list = items.filter((c) => (!fw || c.framework === fw) && (!mood || (c.mood as string[]).includes(mood)));
    if (sort === "az") return [...list].sort((a, b) => a.name.localeCompare(b.name));
    if (sort === "engine") return [...list].sort((a, b) => a.framework.localeCompare(b.framework) || a.name.localeCompare(b.name));
    return list;
  }, [items, fw, mood, sort]);
  const filtered = !!fw || !!mood;

  return (
    <article>
      <PageHeader title={CATEGORY_LABEL[category]} lead={CATEGORY_INFO[category]} />

      {/* toolbar: filters, sort, layout */}
      <div className="mt-6 flex flex-col gap-3 rounded-xl border bg-muted/20 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground tabular-nums">
            {shown.length.toLocaleString()} {shown.length === 1 ? "component" : "components"}
            {query.trim() ? ` matching “${query.trim()}”` : ""}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <Select value={sort} onValueChange={(v) => setSort(v as Sort)}>
              <SelectTrigger size="sm" className="w-36" aria-label="Sort">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">Recommended</SelectItem>
                <SelectItem value="az">Name A–Z</SelectItem>
                <SelectItem value="engine">By engine</SelectItem>
              </SelectContent>
            </Select>
            <div className="flex rounded-md border bg-background p-0.5" role="radiogroup" aria-label="Layout">
              {(["list", "grid"] as const).map((l) => (
                <button
                  key={l}
                  role="radio"
                  aria-checked={layout === l}
                  aria-label={l === "list" ? "List view" : "Grid view"}
                  onClick={() => {
                    setLayout(l);
                    store.set("pm-library-layout", l);
                  }}
                  className={cn("rounded p-1.5 text-muted-foreground transition-colors hover:text-foreground", layout === l && "bg-accent text-foreground")}
                >
                  {l === "list" ? <List className="size-4" /> : <LayoutGrid className="size-4" />}
                </button>
              ))}
            </div>
          </div>
        </div>
        {(engines.length > 1 || moods.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {engines.length > 1 &&
              engines.map((e) => (
                <FilterChip key={e} active={fw === e} onClick={() => setFw(fw === e ? null : e)}>
                  <FrameworkDot fw={e} className="size-1.5" /> {engineName(e)}
                </FilterChip>
              ))}
            {engines.length > 1 && moods.length > 0 && <span className="mx-1 h-4 w-px bg-border" aria-hidden />}
            {moods.map((m) => (
              <FilterChip key={m} active={mood === m} onClick={() => setMood(mood === m ? null : m)}>
                {m}
              </FilterChip>
            ))}
            {filtered && (
              <button
                onClick={() => {
                  setFw(null);
                  setMood(null);
                }}
                className="ml-1 text-xs text-primary hover:underline"
              >
                Reset
              </button>
            )}
          </div>
        )}
      </div>

      <ComponentList
        key={`${layout}|${sort}|${fw}|${mood}`}
        items={shown}
        layout={layout}
        engineName={engineName}
        favorites={favorites}
        onFavorite={onFavorite}
        onOpen={onOpen}
        empty={filtered ? "No components match these filters." : query.trim() ? `No ${CATEGORY_LABEL[category].toLowerCase()} match “${query}”.` : "No components here for this engine."}
      />
    </article>
  );
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs capitalize transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        active ? "border-primary/50 bg-primary/10 text-foreground" : "bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      {active && <Check className="size-3 text-primary" />}
      {children}
    </button>
  );
}

function SearchResults({
  query,
  items,
  engineName,
  favorites,
  onFavorite,
  onOpen,
  onClear,
}: {
  query: string;
  items: ComponentMeta[];
  engineName: (fw: Framework) => string;
  favorites: string[];
  onFavorite: (id: string) => void;
  onOpen: (v: View) => void;
  onClear: () => void;
}) {
  return (
    <article>
      <PageHeader
        title={<>Results for “{query.trim()}”</>}
        lead={`${items.length.toLocaleString()} component${items.length === 1 ? "" : "s"} match.`}
        actions={
          <Button variant="ghost" size="sm" onClick={onClear}>
            <X /> Clear
          </Button>
        }
      />
      <ComponentList
        items={items}
        layout="list"
        engineName={engineName}
        favorites={favorites}
        onFavorite={onFavorite}
        onOpen={onOpen}
        showCategory
        empty="Nothing matches — try another word, or clear the search."
        onClear={onClear}
      />
    </article>
  );
}

/** Docs-style index of components (list rows or text cards), paged. */
function ComponentList({
  items,
  layout,
  engineName,
  favorites,
  onFavorite,
  onOpen,
  showCategory = false,
  empty,
  onClear,
}: {
  items: ComponentMeta[];
  layout: "list" | "grid";
  engineName: (fw: Framework) => string;
  favorites: string[];
  onFavorite: (id: string) => void;
  onOpen: (v: View) => void;
  showCategory?: boolean;
  empty: string;
  onClear?: () => void;
}) {
  const [limit, setLimit] = useState(PAGE);
  if (!items.length)
    return (
      <div className="mt-6 flex flex-col items-start gap-2 rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
        {empty}
        {onClear && (
          <Button variant="ghost" size="sm" onClick={onClear}>
            Clear search
          </Button>
        )}
      </div>
    );
  const page = items.slice(0, limit);
  const star = (c: ComponentMeta) => {
    const on = favorites.includes(c.id);
    return (
      <button
        onClick={() => onFavorite(c.id)}
        aria-label={on ? `Remove ${c.name} from favourites` : `Add ${c.name} to favourites`}
        aria-pressed={on}
        className={cn(
          "shrink-0 rounded p-1 transition-opacity hover:bg-accent focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          on ? "opacity-100" : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100",
        )}
      >
        <Star className={cn("size-3.5", on ? "fill-amber-400 text-amber-400" : "text-muted-foreground")} />
      </button>
    );
  };
  return (
    <>
      {layout === "list" ? (
        <ul className="mt-6 divide-y overflow-hidden rounded-xl border">
          {page.map((c) => (
            <li key={c.id} className="group flex items-start gap-1 pr-2 transition-colors hover:bg-accent/40">
              <button onClick={() => onOpen({ kind: "component", id: c.id })} className="flex min-w-0 flex-1 items-start gap-3 px-4 py-3 text-left focus-visible:bg-accent/50 focus-visible:outline-none">
                <FrameworkDot fw={c.framework} className="mt-1.5" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-sm font-medium">
                    <span className="truncate group-hover:text-primary">{c.name}</span>
                    {showCategory && (
                      <Badge variant="outline" className="shrink-0 text-[10px] font-normal">
                        {CATEGORY_LABEL[c.category]}
                      </Badge>
                    )}
                  </span>
                  <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{c.description}</span>
                </span>
                <span className="mt-0.5 hidden shrink-0 text-xs text-muted-foreground md:block">{engineName(c.framework)}</span>
              </button>
              <span className="mt-2.5">{star(c)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {page.map((c) => (
            <li key={c.id} className="group relative flex flex-col rounded-xl border bg-card transition-[border-color,box-shadow] hover:border-primary/40 hover:shadow-md">
              <button onClick={() => onOpen({ kind: "component", id: c.id })} className="flex flex-1 flex-col gap-1.5 p-4 pr-10 text-left focus-visible:outline-none">
                <span className="truncate text-sm font-medium group-hover:text-primary">{c.name}</span>
                <span className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">{c.description}</span>
                <span className="mt-auto flex flex-wrap items-center gap-1.5 pt-2 text-[11px] text-muted-foreground">
                  <FrameworkDot fw={c.framework} className="size-1.5" /> {engineName(c.framework)}
                  {c.mood.slice(0, 2).map((m) => (
                    <span key={m} className="rounded-full bg-muted px-1.5 py-0.5">
                      {m}
                    </span>
                  ))}
                </span>
              </button>
              <span className="absolute top-3 right-3">{star(c)}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex flex-col items-center gap-2">
        {items.length > limit && (
          <Button variant="outline" onClick={() => setLimit((n) => n + PAGE)}>
            Show more · {(items.length - limit).toLocaleString()} left
          </Button>
        )}
        <span className="text-xs text-muted-foreground">
          Showing {Math.min(limit, items.length).toLocaleString()} of {items.length.toLocaleString()}
        </span>
      </div>
    </>
  );
}

const SECTIONS = [
  { id: "example", label: "Example" },
  { id: "source", label: "Source" },
  { id: "api", label: "API reference" },
];

function ComponentPage({
  comp,
  engine,
  siblings,
  themes,
  favorite,
  onFavorite,
  onOpen,
  onUseInStudio,
}: {
  comp: ComponentMeta;
  engine: string;
  siblings: ComponentMeta[];
  themes: Registry["themes"];
  favorite: boolean;
  onFavorite: () => void;
  onOpen: (v: View) => void;
  onUseInStudio: () => void;
}) {
  const at = siblings.findIndex((c) => c.id === comp.id);
  const prev = at > 0 ? siblings[at - 1] : null;
  const next = at >= 0 && at < siblings.length - 1 ? siblings[at + 1] : null;
  const [source, setSource] = useState<ComponentSource | null | undefined>(undefined);
  const [theme, setTheme] = useState(() => store.get("pm-library-theme", "midnight"));
  const [replay, setReplay] = useState(0);
  const [active, setActive] = useState("example");
  const frameRef = useRef<HTMLDivElement>(null);
  const previewUrl = `/api/registry/${encodeURIComponent(comp.id)}/preview?theme=${encodeURIComponent(theme)}`;

  useEffect(() => {
    let alive = true;
    loadSource(comp).then((s) => alive && setSource(s));
    return () => {
      alive = false;
    };
  }, [comp]);

  // ← / → move between components of this category
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft" && prev) onOpen({ kind: "component", id: prev.id });
      if (e.key === "ArrowRight" && next) onOpen({ kind: "component", id: next.id });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prev, next, onOpen]);

  // "On this page": highlight the section being read
  useEffect(() => {
    const els = SECTIONS.map((s) => document.getElementById(`lib-${s.id}`)).filter((x): x is HTMLElement => !!x);
    const io = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setActive(top.target.id.replace("lib-", ""));
      },
      { rootMargin: "-80px 0px -55% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  return (
    <div className="flex gap-10">
      <article className="min-w-0 flex-1">
        <PageHeader
          title={
            <span className="flex items-center gap-2.5">
              <FrameworkDot fw={comp.framework} className="size-2.5" />
              {comp.name}
            </span>
          }
          lead={comp.description}
          actions={
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="outline" size="icon" className="size-8" aria-pressed={favorite} aria-label={favorite ? "Remove from favourites" : "Add to favourites"} onClick={onFavorite}>
                    <Star className={cn(favorite && "fill-amber-400 text-amber-400")} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{favorite ? "Remove from favourites" : "Add to favourites"}</TooltipContent>
              </Tooltip>
              <Button size="sm" onClick={onUseInStudio}>
                <Wand2 /> Use in the studio
              </Button>
            </>
          }
        />
        <div className="mt-4 flex flex-wrap items-center gap-1.5">
          <Badge variant="secondary">{engine}</Badge>
          <Badge variant="outline">{CATEGORY_LABEL[comp.category]}</Badge>
          {comp.mood.map((m) => (
            <Badge key={m} variant="outline" className="text-muted-foreground">
              {m}
            </Badge>
          ))}
        </div>

        <Section id="example" title="Example">
          <Tabs defaultValue="preview">
            <div className="flex flex-wrap items-center gap-2">
              <TabsList>
                <TabsTrigger value="preview">
                  <Eye /> Preview
                </TabsTrigger>
                <TabsTrigger value="code">
                  <Code2 /> Code
                </TabsTrigger>
              </TabsList>
              {/* preview controls */}
              <div className="ml-auto flex items-center gap-1">
                <Select
                  value={theme}
                  onValueChange={(v) => {
                    setTheme(v);
                    store.set("pm-library-theme", v);
                  }}
                >
                  <SelectTrigger size="sm" className="w-40" aria-label="Preview theme">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {themes.map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        <span className="size-3 shrink-0 rounded-full border" style={{ background: `linear-gradient(135deg, ${t.bg} 50%, ${t.accent} 50%)` }} aria-hidden />
                        {t.name.replace(" (light)", "")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <IconAction label="Replay" onClick={() => setReplay((n) => n + 1)}>
                  <RotateCcw />
                </IconAction>
                <IconAction label="Full screen" onClick={() => frameRef.current?.requestFullscreen?.().catch(() => toast.error("Full screen isn't available here"))}>
                  <Maximize2 />
                </IconAction>
                <IconAction label="Open in a new tab" onClick={() => window.open(previewUrl, "_blank", "noopener")}>
                  <ExternalLink />
                </IconAction>
              </div>
            </div>
            <TabsContent value="preview" className="mt-3">
              <div ref={frameRef} className="relative aspect-video overflow-hidden rounded-xl border bg-black">
                <iframe key={`${theme}|${replay}`} title={`${comp.name} preview`} src={previewUrl} className="absolute inset-0 size-full border-0" sandbox="allow-scripts" />
              </div>
            </TabsContent>
            <TabsContent value="code" className="mt-3">
              <CodeBlock title="Usage" subtitle="add it to a slide spec" code={usageSnippet(comp)} />
            </TabsContent>
          </Tabs>
        </Section>

        <Section id="source" title="Source">
          {source === undefined ? (
            <div className="flex items-center gap-2 rounded-lg border px-4 py-6 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Loading source…
            </div>
          ) : source ? (
            <CodeBlock title={source.file} subtitle={source.shared ? "shared player for every Lottie animation" : undefined} code={source.code} numbered collapsible />
          ) : (
            <p className="rounded-lg border px-4 py-6 text-sm text-muted-foreground">The source for this component isn&apos;t available in this build.</p>
          )}
        </Section>

        <Section id="api" title="API reference">
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="w-28 px-4 py-2 font-medium sm:w-40">Property</th>
                  <th className="px-4 py-2 font-medium">Value</th>
                </tr>
              </thead>
              <tbody className="[&_td]:px-4 [&_td]:py-2.5 [&_td:first-child]:align-top [&_td:first-child]:text-muted-foreground [&_tr]:border-t">
                <tr>
                  <td>id</td>
                  <td>
                    <span className="flex items-center gap-1">
                      <code className="font-mono text-xs break-all">{comp.id}</code>
                      <CopyButton text={comp.id} label="" className="ml-auto" />
                    </span>
                  </td>
                </tr>
                <tr>
                  <td>Category</td>
                  <td>
                    <button className="hover:text-primary hover:underline" onClick={() => onOpen({ kind: "category", category: comp.category })}>
                      {CATEGORY_LABEL[comp.category]}
                    </button>
                  </td>
                </tr>
                <tr>
                  <td>Engine</td>
                  <td>{engine}</td>
                </tr>
                <tr>
                  <td>Built with</td>
                  <td>
                    {comp.uses.length ? (
                      <span className="flex flex-wrap gap-1">
                        {comp.uses.map((u) => (
                          <code key={u} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                            {u}
                          </code>
                        ))}
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
                <tr>
                  <td>Mood</td>
                  <td>{comp.mood.length ? comp.mood.join(", ") : "—"}</td>
                </tr>
                {comp.media && (
                  <tr>
                    <td>Media</td>
                    <td>Shows {comp.media === "many" ? "your images" : "your image"}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Section>

        {/* previous / next in this category */}
        {(prev || next) && (
          <div className="mt-12 grid gap-3 border-t pt-6 sm:grid-cols-2">
            {prev ? <PagerLink dir="prev" comp={prev} onClick={() => onOpen({ kind: "component", id: prev.id })} /> : <span className="hidden sm:block" />}
            {next && <PagerLink dir="next" comp={next} onClick={() => onOpen({ kind: "component", id: next.id })} />}
          </div>
        )}
      </article>

      {/* on this page */}
      <aside className="sticky top-20 hidden h-fit w-44 shrink-0 2xl:block">
        <p className="mb-2 text-xs font-semibold">On this page</p>
        <ul className="flex flex-col gap-1.5 border-l text-[13px]">
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <button
                onClick={() => document.getElementById(`lib-${s.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
                className={cn(
                  "-ml-px border-l pl-3 transition-colors",
                  active === s.id ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:border-foreground hover:text-foreground",
                )}
              >
                {s.label}
              </button>
            </li>
          ))}
        </ul>
        <p className="mt-6 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Kbd>←</Kbd>
          <Kbd>→</Kbd> previous / next
        </p>
      </aside>
    </div>
  );
}

function IconAction({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon" className="size-8" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function PagerLink({ dir, comp, onClick }: { dir: "prev" | "next"; comp: ComponentMeta; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "group flex min-w-0 flex-col gap-1 rounded-xl border px-4 py-3 transition-colors hover:border-primary/40 hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        dir === "next" ? "items-end text-right" : "items-start text-left",
      )}
    >
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        {dir === "prev" ? (
          <>
            <ArrowLeft className="size-3 transition-transform group-hover:-translate-x-0.5" /> Previous
          </>
        ) : (
          <>
            Next <ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5" />
          </>
        )}
      </span>
      <span className="w-full truncate text-sm font-medium group-hover:text-primary">{comp.name}</span>
    </button>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={`lib-${id}`} className="mt-10 scroll-mt-20">
      <h2 className="group mb-4 flex items-center gap-2 border-b pb-2 text-xl font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

function PageSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <Skeleton className="h-9 w-64" />
      <Skeleton className="h-4 w-full max-w-xl" />
      <Skeleton className="h-4 w-2/3 max-w-md" />
      <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} className="h-28 rounded-xl" />
        ))}
      </div>
    </div>
  );
}

// ───────────────────────── code ─────────────────────────

const COLLAPSED_LINES = 24;

function CodeBlock({ title, subtitle, code, numbered = false, collapsible = false }: { title: string; subtitle?: string; code: string; numbered?: boolean; collapsible?: boolean }) {
  const lines = code.replace(/\n$/, "").split("\n");
  const long = collapsible && lines.length > COLLAPSED_LINES + 4;
  const [expanded, setExpanded] = useState(false);
  const shown = long && !expanded ? lines.slice(0, COLLAPSED_LINES) : lines;
  return (
    <div className="overflow-hidden rounded-xl border bg-muted/30">
      <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-2">
        <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-mono text-xs font-medium">{title}</span>
        {subtitle && <span className="hidden min-w-0 truncate text-[11px] text-muted-foreground sm:inline">{subtitle}</span>}
        <span className="ml-auto hidden text-[11px] text-muted-foreground tabular-nums sm:inline">{lines.length} lines</span>
        <CopyButton text={code} label="Copy" />
      </div>
      <div className="relative">
        <pre className={cn("overflow-auto py-3 font-mono text-[12px] leading-[1.6]", expanded ? "max-h-[70vh]" : "max-h-[60vh]")}>
          <code className="block min-w-fit">
            {shown.map((l, i) => (
              <span key={i} className="flex px-3 hover:bg-accent/40">
                {numbered && <span className="mr-4 w-8 shrink-0 text-right text-muted-foreground/50 select-none">{i + 1}</span>}
                <span className="whitespace-pre">{l || " "}</span>
              </span>
            ))}
          </code>
        </pre>
        {long && (
          <div className={cn("flex justify-center pb-3", !expanded && "absolute inset-x-0 bottom-0 bg-gradient-to-t from-background via-background/80 to-transparent pt-12")}>
            <Button variant="secondary" size="sm" onClick={() => setExpanded((e) => !e)}>
              {expanded ? "Collapse" : `Expand all ${lines.length} lines`}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function CopyButton({ text, label, className }: { text: string; label: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={label || "Copy"}
      className={cn("h-7 gap-1.5 px-2 font-mono text-[11px]", className)}
      onClick={() => {
        navigator.clipboard?.writeText(text).then(
          () => {
            setDone(true);
            setTimeout(() => setDone(false), 1400);
          },
          () => toast.error("Couldn't copy"),
        );
      }}
    >
      {done ? <Check className="text-emerald-500" /> : <Copy />} {done ? (label ? "Copied" : "") : label}
    </Button>
  );
}
