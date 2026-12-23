import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, Camera, Check, ChevronDown, CloudOff, FileUp, Hammer, History, Lightbulb, Loader2, Magnet, Maximize, MousePointer2, Move, Play, Plus, Redo2, Rotate3d, Scaling, Sparkles, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { studio3dApi } from "@/lib/studio3d-api";
import { cn } from "@/lib/utils";
import { LIGHTS, LIMITS, MY_ASSET, SHAPES, type DesignMessage, type Media } from "@backend/lib/studio3d/scene-types";
import type { Hud } from "./engine/sim";
import { ChatPanel } from "./editor/chat-panel";
import { Hierarchy } from "./editor/hierarchy";
import { Inspector } from "./editor/inspector";
import { ACCEPT, Library, placeMedia, uploadFiles } from "./editor/library";
import { MakeContext, type MakeRequest } from "./editor/make-context";
import { MakeDialog, seamlessMade } from "./editor/make-dialog";
import { EditorContext, createEditor, fileMap, useEditor, useEditorStore, type EditorStore, type Tool } from "./editor/state";
import { Timeline } from "./editor/timeline";
import { VersionsDialog } from "./editor/versions-dialog";
import { Viewport } from "./editor/viewport";
import { BuildDialog } from "./editor/build-dialog";
import { GameView } from "./engine/game-view";

const ScriptEditor = lazy(() => import("./editor/script-editor"));

/**
 * 3D Studio · one design. Dev: the chat, the objects and the library on the left, the scene in the middle, properties on
 * the right, scripts and animations below; Play runs it. Build: a link, a web build, a 3D file or a video.
 */
export function DesignEditor({ designId, onBack }: { designId: string; onBack: () => void }) {
  const [loaded, setLoaded] = useState<{ store: EditorStore; messages: DesignMessage[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let alive = true;
    Promise.all([studio3dApi.get(designId), studio3dApi.assets(), studio3dApi.media()])
      .then(([{ design, messages }, assets, media]) => alive && setLoaded({ store: createEditor(design, assets, media), messages }))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [designId, round]);

  if (error)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm text-muted-foreground">{error}</p>
        <Button variant="outline" onClick={onBack}>
          <ArrowLeft /> Back to designs
        </Button>
      </div>
    );
  if (!loaded)
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <Loader2 className="mr-2 size-4 animate-spin" /> Loading design…
      </div>
    );
  return (
    <EditorContext.Provider value={loaded.store}>
      <Editor
        first={loaded.messages}
        onBack={onBack}
        onReload={() => {
          setLoaded(null);
          setRound((r) => r + 1);
        }}
      />
    </EditorContext.Provider>
  );
}

const WIDE = "(min-width: 900px)";
function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const q = window.matchMedia(WIDE);
    const on = () => setWide(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return wide;
}

/** Put finished AI media into the design they were made for. */
function applyMade(store: EditorStore, m: Media) {
  const { scene, addAsset, setComponent } = store.getState();
  if (m.kind === "model") {
    // made for a stand-in: takes its place, and keeps its behaviours, script and position
    const standIn = scene.objects.find((x) => x.id === m.target);
    if (standIn?.components.mesh) {
      setComponent(standIn.id, "mesh", { shape: "model", asset: MY_ASSET + m.id, size: standIn.components.mesh.size });
      toast.success(`${standIn.name} has its new model`);
      return;
    }
    addAsset({ id: MY_ASSET + m.id, name: m.name, size: m.size ?? [1, 1, 1] });
    toast.success(`${m.name} is in the scene`);
    return;
  }
  const o = m.source === "cinematic" ? undefined : scene.objects.find((x) => x.id === m.target);
  if (!o?.components.mesh || (m.kind !== "image" && m.kind !== "video")) {
    toast.success(`${m.name} is done. It's in Library, My files.`);
    return;
  }
  // a texture that repeats: one tile about every two metres
  const size = o.components.mesh.size;
  const repeat: [number, number] = seamlessMade.has(m.id) ? [Math.max(1, Math.round(Math.max(size[0], size[2]) / 2)), Math.max(1, Math.round((size[1] > 0.3 ? size[1] : size[2]) / 2))] : [1, 1];
  setComponent(o.id, "material", { ...(o.components.material ?? { preset: "matte", color: "#ffffff" }), map: { media: m.id, type: m.kind, repeat } });
  toast.success(`${m.name} is on ${o.name}`);
}

/** While something is being made: ask how it goes, and use it when it is done. */
function useMaking() {
  const store = useEditorStore();
  const running = useEditor((e) => e.media.some((m) => m.status === "running"));
  const locked = useEditor((e) => e.locked);
  const media = useEditor((e) => e.media);
  const id = useEditor((e) => e.design.id);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(
      () =>
        void studio3dApi.media().then(
          (now) => {
            const was = new Map(store.getState().media.map((m) => [m.id, m]));
            for (const m of now) if (m.status === "failed" && was.get(m.id)?.status === "running") toast.error(`${m.name}: ${m.error ?? "it couldn't be made"}`);
            store.getState().setMedia(() => now);
          },
          () => undefined,
        ),
      4000,
    );
    return () => clearInterval(t);
  }, [running, store]);
  const applying = useRef(new Set<string>());
  useEffect(() => {
    if (locked) return;
    for (const m of media) {
      if (m.status !== "done" || m.applied || m.designId !== id || applying.current.has(m.id)) continue;
      applying.current.add(m.id);
      applyMade(store, m);
      store.getState().setMedia((all) => all.map((x) => (x.id === m.id ? { ...x, applied: true } : x)));
      void studio3dApi.mediaApplied(m.id).catch(() => undefined);
    }
  }, [media, locked, id, store]);
}

function useShortcuts(playing: boolean, onPlay: () => void) {
  const store = useEditorStore();
  useEffect(() => {
    if (playing) return;
    const on = (e: KeyboardEvent) => {
      const at = e.target as HTMLElement;
      if (at.closest?.("input:not([type=checkbox]):not([type=range]):not([type=color]), textarea, [contenteditable=true], [role=dialog], [role=menu], [role=listbox], .monaco-editor")) return;
      const s = store.getState();
      const run = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      if (e.ctrlKey || e.metaKey) {
        const key = e.key.toLowerCase();
        if (key === "z") run(e.shiftKey ? s.redo : s.undo);
        else if (key === "y") run(s.redo);
        else if (key === "d") run(s.duplicate);
        else if (key === "g") run(e.shiftKey ? s.ungroup : s.group);
        else if (key === "a") run(() => s.pick(s.scene.objects.filter((o) => !o.parent && !o.locked).map((o) => o.id)));
        else if (key === "c" && s.picked.length && !window.getSelection()?.toString()) run(s.copy);
        else if (key === "v") run(s.paste);
        else if (key === "s") run(() => void s.flush().then(() => toast.success("Saved"), (x: Error) => toast.error(x.message)));
        else if (key === "p") run(onPlay);
        return;
      }
      if (e.altKey) return;
      const tools: Record<string, Tool> = { q: "select", w: "move", e: "rotate", r: "scale" };
      const tool = tools[e.key.toLowerCase()];
      if (tool) store.setState({ tool });
      else if (e.key === "f" || e.key === "F") s.view?.frame(s.picked.length ? s.picked : undefined);
      else if (e.key === "Delete" || e.key === "Backspace") run(() => s.remove());
      else if (e.key === "Escape") s.pick([]);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [store, playing, onPlay]);
}

type Side = "chat" | "objects" | "library" | "properties";
const SIDES: Record<Side, string> = { chat: "Chat", objects: "Objects", library: "Library", properties: "Properties" };

function Editor({ first, onBack, onReload }: { first: DesignMessage[]; onBack: () => void; onReload: () => void }) {
  const store = useEditorStore();
  const wide = useWide();
  const [messages, setMessages] = useState(first);
  const [side, setSide] = useState<Side>(() => (first.length || !store.getState().scene.objects.length ? "chat" : "objects"));
  const [playing, setPlaying] = useState(false);
  const [log, setLog] = useState<Hud["log"]>([]);
  const [making, setMaking] = useState<MakeRequest | null>(null);
  const [dialog, setDialog] = useState<"versions" | "build" | null>(null);
  const scene = useEditor((e) => e.scene);
  const title = useEditor((e) => e.design.title);
  const assets = useEditor((e) => e.assets);
  const media = useEditor((e) => e.media);
  const dock = useEditor((e) => e.dock);

  const play = useCallback(() => {
    if (store.getState().locked) return;
    store.setState({ preview: null });
    setLog([]);
    setPlaying(true);
  }, [store]);
  useMaking();
  useShortcuts(playing, play);

  // leaving with something unsaved
  useEffect(() => {
    const on = (e: BeforeUnloadEvent) => {
      if (store.getState().save === "saved") return;
      void store.getState().flush().catch(() => undefined);
      e.preventDefault();
    };
    window.addEventListener("beforeunload", on);
    return () => {
      window.removeEventListener("beforeunload", on);
      void store.getState().flush().catch(() => undefined);
    };
  }, [store]);

  const back = async () => {
    try {
      await store.getState().flush();
      onBack();
    } catch (e) {
      toast.error(`Not saved yet: ${(e as Error).message}`, { action: { label: "Leave anyway", onClick: onBack } });
    }
  };

  const bundle = useMemo(() => (playing ? { title, scene, files: fileMap(assets, media) } : null), [playing, title, scene, assets, media]);
  const panel = (s: Side) =>
    s === "chat" ? <ChatPanel messages={messages} onMessages={(m) => setMessages((was) => [...was, ...m])} /> : s === "objects" ? <Hierarchy /> : s === "library" ? <Library /> : <Inspector />;
  const tabs = (list: Side[]) => (
    <div className="flex h-full min-h-0 flex-col">
      <div role="tablist" className="flex h-9 shrink-0 items-center gap-1 border-b px-1.5">
        {list.map((s) => (
          <button key={s} type="button" role="tab" aria-selected={side === s} onClick={() => setSide(s)} className={cn("h-7 rounded-md px-2.5 text-xs", side === s ? "bg-secondary font-medium" : "text-muted-foreground hover:bg-muted")}>
            {SIDES[s]}
          </button>
        ))}
      </div>
      {/* the chat stays: it may be waiting for the agent */}
      {list.map((s) => (s === "chat" || s === side) && <div key={s} className={cn("min-h-0 flex-1", s !== side && "hidden")}>{panel(s)}</div>)}
    </div>
  );
  const view = (
    <div className="relative h-full min-h-0 overflow-hidden">
      <DropArea>
        <Viewport />
      </DropArea>
      <Toolbar />
      <SaveBanner onReload={onReload} />
    </div>
  );
  const low = (dock || log.length > 0) && <Dock log={log} onClearLog={() => setLog([])} />;

  return (
    <MakeContext.Provider value={setMaking}>
      <div className="flex h-full min-h-0 flex-col">
        <TopBar onBack={() => void back()} onPlay={play} onVersions={() => setDialog("versions")} onBuild={() => setDialog("build")} />
        <div className="relative min-h-0 flex-1">
          {playing && bundle ? (
            <GameView bundle={bundle} onExit={() => setPlaying(false)} onLog={setLog} />
          ) : wide ? (
            <ResizablePanelGroup orientation="horizontal">
              <ResizablePanel id="left" defaultSize="300px" minSize="220px" maxSize="45%">
                {tabs(["chat", "objects", "library"])}
              </ResizablePanel>
              <ResizableHandle />
              <ResizablePanel id="view" minSize="25%">
                {low ? (
                  <ResizablePanelGroup orientation="vertical">
                    <ResizablePanel id="scene" minSize="20%">
                      {view}
                    </ResizablePanel>
                    <ResizableHandle />
                    <ResizablePanel id="dock" defaultSize="260px" minSize="120px">
                      {low}
                    </ResizablePanel>
                  </ResizablePanelGroup>
                ) : (
                  view
                )}
              </ResizablePanel>
              <ResizableHandle />
              <ResizablePanel id="right" defaultSize="280px" minSize="230px" maxSize="40%">
                <Inspector />
              </ResizablePanel>
            </ResizablePanelGroup>
          ) : (
            <div className="flex h-full min-h-0 flex-col">
              <div className="min-h-0 flex-1">{view}</div>
              <div className="h-[46%] min-h-0 border-t">{low || tabs(["chat", "objects", "library", "properties"])}</div>
            </div>
          )}
        </div>
      </div>
      {making && <MakeDialog request={making} onClose={() => setMaking(null)} />}
      {dialog === "versions" && <VersionsDialog onClose={() => setDialog(null)} />}
      {dialog === "build" && <BuildDialog onClose={() => setDialog(null)} />}
    </MakeContext.Provider>
  );
}

function TopBar({ onBack, onPlay, onVersions, onBuild }: { onBack: () => void; onPlay: () => void; onVersions: () => void; onBuild: () => void }) {
  const store = useEditorStore();
  const design = useEditor((e) => e.design);
  const save = useEditor((e) => e.save);
  const locked = useEditor((e) => e.locked);
  const undo = useEditor((e) => e.past.length > 0);
  const redo = useEditor((e) => e.future.length > 0);
  const [title, setTitle] = useState<string | null>(null);
  const saveTitle = async () => {
    const next = title?.trim();
    setTitle(null);
    if (!next || next === design.title) return;
    try {
      const d = await studio3dApi.rename(design.id, next);
      store.setState((s) => ({ design: { ...s.design, title: d.title } }));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
      <Button variant="ghost" size="icon-sm" aria-label="Back to designs" onClick={onBack}>
        <ArrowLeft />
      </Button>
      <input
        aria-label="Design name"
        value={title ?? design.title}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => void saveTitle()}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        maxLength={80}
        className="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-1 text-sm font-medium outline-none hover:bg-muted focus:bg-muted"
      />
      <span className="hidden items-center gap-1 px-1 text-xs text-muted-foreground sm:flex" role="status">
        {save === "saved" ? <Check className="size-3" /> : save === "offline" || save === "stale" ? <CloudOff className="size-3" /> : <Loader2 className="size-3 animate-spin" />}
        {save === "saved" ? "Saved" : save === "offline" || save === "stale" ? "Not saved" : "Saving"}
      </span>
      <Button variant="ghost" size="icon-sm" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!undo || locked} onClick={() => store.getState().undo()}>
        <Undo2 />
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!redo || locked} onClick={() => store.getState().redo()}>
        <Redo2 />
      </Button>
      <Button variant="ghost" size="sm" aria-label="Versions" disabled={locked} onClick={onVersions}>
        <History /> <span className="tabular-nums">v{design.version}</span>
      </Button>
      <Button variant="outline" size="sm" disabled={locked} onClick={onBuild}>
        <Hammer /> <span className="max-sm:hidden">Build</span>
      </Button>
      <Button size="sm" disabled={locked} title="Play (Ctrl+P)" onClick={onPlay}>
        <Play /> Play
      </Button>
    </header>
  );
}

const TOOLS: { tool: Tool; label: string; key: string; icon: typeof Move }[] = [
  { tool: "select", label: "Select", key: "Q", icon: MousePointer2 },
  { tool: "move", label: "Move", key: "W", icon: Move },
  { tool: "rotate", label: "Turn", key: "E", icon: Rotate3d },
  { tool: "scale", label: "Size", key: "R", icon: Scaling },
];

function Toolbar() {
  const store = useEditorStore();
  const tool = useEditor((e) => e.tool);
  const snap = useEditor((e) => e.snap);
  const locked = useEditor((e) => e.locked);
  const full = useEditor((e) => e.scene.objects.length >= LIMITS.objects);
  return (
    <div className="absolute top-2 left-2 flex flex-wrap items-center gap-1 rounded-lg border bg-background/90 p-1 backdrop-blur-sm">
      <AddMenu disabled={locked || full} />
      <span className="mx-0.5 h-5 w-px bg-border" />
      {TOOLS.map(({ tool: t, label, key, icon: I }) => (
        <Button key={t} size="icon-sm" variant={tool === t ? "secondary" : "ghost"} aria-pressed={tool === t} aria-label={label} title={`${label} (${key})`} onClick={() => store.setState({ tool: t })}>
          <I />
        </Button>
      ))}
      <span className="mx-0.5 h-5 w-px bg-border" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant={snap ? "secondary" : "ghost"} title="Move in steps">
            <Magnet /> <span className="tabular-nums">{snap ? `${snap} m` : "Off"}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>Move in steps of</DropdownMenuLabel>
          {[0, 0.1, 0.25, 0.5, 1].map((v) => (
            <DropdownMenuItem key={v} onSelect={() => store.setState({ snap: v })}>
              {v ? `${v} m, 15°` : "Off"} {snap === v && <Check className="ml-auto" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button size="icon-sm" variant="ghost" aria-label="Show everything" title="Show everything" onClick={() => store.getState().view?.frame()}>
        <Maximize />
      </Button>
    </div>
  );
}

const NAMES: Record<string, string> = { torus: "Ring", plane: "Floor", tree: "Tree", pine: "Pine" };
function AddMenu({ disabled }: { disabled: boolean }) {
  const store = useEditorStore();
  const input = useRef<HTMLInputElement>(null);
  const add = () => store.getState();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" disabled={disabled}>
            <Plus /> Add <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-48">
          <DropdownMenuLabel>Shapes</DropdownMenuLabel>
          <div className="grid grid-cols-3">
            {SHAPES.map((s) => (
              <DropdownMenuItem key={s} className="justify-center text-xs" onSelect={() => add().addShape(s)}>
                {NAMES[s] ?? s[0].toUpperCase() + s.slice(1)}
              </DropdownMenuItem>
            ))}
          </div>
          <DropdownMenuSeparator />
          {LIGHTS.map((l) => (
            <DropdownMenuItem key={l} onSelect={() => add().addLight(l)}>
              <Lightbulb /> {l === "point" ? "Bulb" : l === "spot" ? "Spotlight" : "Sun"}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => add().add({ name: "Fire", components: { particles: { preset: "fire", color: "#ffffff", amount: 1, size: 1 } } })}>
            <Sparkles /> Particles
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              const v = add().view?.camera();
              const order = Math.max(0, ...add().scene.objects.map((o) => o.components.camera?.order ?? 0)) + 1;
              if (v) add().add({ name: `Camera ${order}`, position: v.position, rotation: v.rotation, components: { camera: { fov: v.fov, order } } });
            }}
          >
            <Camera /> Camera, from this view
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => add().add({ name: "Empty", components: {} })}>
            <Plus /> Empty object
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => input.current?.click()}>
            <FileUp /> File from this device
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={ACCEPT}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          void uploadAndPlace(store, files);
        }}
      />
    </>
  );
}

async function uploadAndPlace(store: EditorStore, files: File[]) {
  const id = toast.loading("Uploading…");
  const made = await uploadFiles(store, files, (t) => t && toast.loading(t, { id }));
  toast.dismiss(id);
  for (const m of made) {
    // each on its own, not one on top of the other
    store.getState().pick([]);
    placeMedia(store, m);
  }
}

/** Files dropped on the view are uploaded and put into the scene. */
function DropArea({ children }: { children: React.ReactNode }) {
  const store = useEditorStore();
  const [over, setOver] = useState(false);
  return (
    <div
      className={cn("absolute inset-0", over && "ring-2 ring-primary ring-inset")}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        void uploadAndPlace(store, [...e.dataTransfer.files]);
      }}
    >
      {children}
    </div>
  );
}

function SaveBanner({ onReload }: { onReload: () => void }) {
  const store = useEditorStore();
  const save = useEditor((e) => e.save);
  const problem = useEditor((e) => e.problem);
  const locked = useEditor((e) => e.locked);
  if (locked) return <p className="absolute bottom-3 left-3 rounded-md border bg-background/90 px-2.5 py-1.5 text-xs">The agent is working on the scene.</p>;
  if (save !== "stale" && !(save === "offline" && problem)) return null;
  return (
    <div role="alert" className="absolute right-3 bottom-3 left-3 flex flex-wrap items-center gap-2 rounded-lg border bg-background px-3 py-2 text-xs">
      <AlertTriangle className="size-4 shrink-0 text-destructive" />
      <span className="min-w-0 flex-1">{save === "stale" ? "This design was changed in another tab, so your last changes can't be saved over it." : `Not saved: ${problem}`}</span>
      {save === "stale" ? (
        <Button size="xs" variant="outline" onClick={onReload}>
          Load the newest
        </Button>
      ) : (
        <Button size="xs" variant="outline" onClick={() => void store.getState().flush().catch(() => undefined)}>
          Try again
        </Button>
      )}
    </div>
  );
}

function Dock({ log, onClearLog }: { log: Hud["log"]; onClearLog: () => void }) {
  const store = useEditorStore();
  const dock = useEditor((e) => e.dock);
  const objects = useEditor((e) => e.scene.objects);
  const nameOf = (id: string) => objects.find((o) => o.id === id)?.name ?? "";
  const has = dock && objects.find((o) => o.id === dock.id)?.components[dock.kind];
  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={dock?.kind === "animation" ? "Animation" : "Script"}>
      <div className="flex h-9 shrink-0 items-center gap-2 border-b pr-1.5 pl-3 text-xs">
        <span className="min-w-0 flex-1 truncate font-medium">{has ? `${dock.kind === "script" ? "Script" : "Animation"} of ${nameOf(dock.id)}` : "From the last time you played"}</span>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Close"
          onClick={() => {
            store.setState({ dock: null });
            onClearLog();
          }}
        >
          <X />
        </Button>
      </div>
      {log.length > 0 && (
        <ul className={cn("shrink-0 overflow-y-auto border-b px-3 py-1.5 font-mono text-[11px] [scrollbar-width:thin]", has ? "max-h-24" : "max-h-full")} aria-label="Script messages">
          {log.map((l, i) => (
            <li key={i} className={cn("break-words", l.error ? "text-destructive" : "text-muted-foreground")}>
              {l.id && (
                <button type="button" className="underline-offset-2 hover:underline" onClick={() => store.setState({ dock: { kind: "script", id: l.id }, picked: [l.id] })}>
                  {nameOf(l.id)}
                </button>
              )}{" "}
              {l.text}
            </li>
          ))}
        </ul>
      )}
      {has && (
        <div className="min-h-0 flex-1">
          {dock.kind === "script" ? (
            <Suspense fallback={<Loader2 className="m-4 size-4 animate-spin text-muted-foreground" />}>
              <ScriptEditor key={dock.id} id={dock.id} />
            </Suspense>
          ) : (
            <Timeline key={dock.id} id={dock.id} />
          )}
        </div>
      )}
    </section>
  );
}
