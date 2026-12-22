import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUp, Footprints, Loader2, Maximize, Rotate3d, Square } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { studio3dApi } from "@/lib/studio3d-api";
import type { AssetInfo, Design, DesignMessage } from "@backend/lib/studio3d/scene-types";
import { SceneView, type ViewMode } from "./scene-view";

const STARTERS = [
  "A two-storey glass office building with a parking lot and some trees",
  "A small park with a fountain, benches, lamps and a path",
  "A modern villa with a flat roof and a swimming pool",
  "A city street with shops on both sides",
];

/** 3D Studio · one design: the chat with the 3D agent on the left, the scene on the right (orbit or walk). */
export function DesignEditor({ designId, onBack }: { designId: string; onBack: () => void }) {
  const [design, setDesign] = useState<Design | null>(null);
  const [messages, setMessages] = useState<DesignMessage[]>([]);
  const [assets, setAssets] = useState<AssetInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState<{ abort: AbortController } | null>(null);
  const [mode, setMode] = useState<ViewMode>("orbit");
  const [locked, setLocked] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const [title, setTitle] = useState("");
  const listEnd = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([studio3dApi.get(designId), studio3dApi.assets()])
      .then(([{ design, messages }, assets]) => {
        if (!alive) return;
        setDesign(design);
        setTitle(design.title);
        setMessages(messages);
        setAssets(assets);
      })
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [designId]);

  useEffect(() => {
    // braces: scrollIntoView returns a promise in current browsers, and an effect may only return a clean-up
    listEnd.current?.scrollIntoView({ block: "end" });
  }, [messages, sending]);

  const send = async (message: string) => {
    const m = message.trim();
    if (!m || sending || !design) return;
    const abort = new AbortController();
    setSending({ abort });
    try {
      const wasEmpty = design.scene.objects.length === 0;
      const res = await studio3dApi.chat(design.id, m, abort.signal);
      setDesign(res.design);
      setMessages((prev) => [...prev, ...res.messages]);
      setText("");
      // the first build: show all of it
      if (wasEmpty && res.design.scene.objects.length) setFrameKey((k) => k + 1);
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast.error((e as Error).message);
    } finally {
      setSending(null);
    }
  };

  const saveTitle = async () => {
    if (!design || !title.trim() || title.trim() === design.title) return setTitle(design?.title ?? "");
    try {
      setDesign(await studio3dApi.rename(design.id, title));
    } catch (e) {
      toast.error((e as Error).message);
      setTitle(design.title);
    }
  };

  if (error)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm text-muted-foreground">{error}</p>
        <Button variant="outline" onClick={onBack}>
          <ArrowLeft /> Back to designs
        </Button>
      </div>
    );
  if (!design)
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <Loader2 className="mr-2 size-4 animate-spin" /> Loading design…
      </div>
    );

  const count = design.scene.objects.length;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b px-2">
        <Button variant="ghost" size="icon-sm" aria-label="Back to designs" onClick={onBack}>
          <ArrowLeft />
        </Button>
        <input
          aria-label="Design name"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={saveTitle}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          maxLength={80}
          className="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-1 text-sm font-medium outline-none hover:bg-muted focus:bg-muted"
        />
        <span className="hidden text-xs text-muted-foreground tabular-nums sm:inline">
          {count} object{count === 1 ? "" : "s"} · v{design.version}
        </span>
        <div className="flex items-center rounded-lg border p-0.5" role="group" aria-label="View">
          <Button size="sm" variant={mode === "orbit" ? "secondary" : "ghost"} aria-pressed={mode === "orbit"} onClick={() => setMode("orbit")}>
            <Rotate3d /> Orbit
          </Button>
          <Button size="sm" variant={mode === "walk" ? "secondary" : "ghost"} aria-pressed={mode === "walk"} onClick={() => setMode("walk")}>
            <Footprints /> Walk
          </Button>
        </div>
        {mode === "orbit" && (
          <Button size="icon-sm" variant="ghost" title="Show the whole scene" aria-label="Show the whole scene" onClick={() => setFrameKey((k) => k + 1)}>
            <Maximize />
          </Button>
        )}
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* chat */}
        <aside className="order-2 flex max-h-[45%] min-h-0 flex-col border-t md:order-1 md:max-h-none md:w-[360px] md:shrink-0 md:border-t-0 md:border-r">
          <div className="min-h-0 flex-1 overflow-y-auto p-3 [scrollbar-width:thin]">
            {!messages.length && !sending && (
              <div className="flex flex-col gap-2">
                <p className="text-sm text-muted-foreground">Describe what to build. The agent places it on the ground in metres; ask for changes as you go.</p>
                {STARTERS.map((s) => (
                  <button key={s} type="button" onClick={() => send(s)} className="rounded-lg border px-3 py-2 text-left text-sm transition-colors hover:border-primary/40 hover:bg-accent">
                    {s}
                  </button>
                ))}
              </div>
            )}
            <ul className="flex flex-col gap-3">
              {messages.map((m) => (
                <li key={m.id} className={cn("flex flex-col gap-1", m.role === "user" ? "items-end" : "items-start")}>
                  <div className={cn("max-w-[90%] rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap", m.role === "user" ? "bg-primary text-primary-foreground" : "bg-muted")}>{m.content}</div>
                  {m.role === "assistant" && m.meta && (
                    <span className="px-1 text-[11px] text-muted-foreground">
                      {m.meta.applied ? `${m.meta.applied} change${m.meta.applied === 1 ? "" : "s"}${m.meta.version ? ` · v${m.meta.version}` : ""}` : "no changes"}
                      {m.meta.skipped?.length ? ` · ${m.meta.skipped.length} skipped` : ""}
                    </span>
                  )}
                  {m.role === "assistant" && !!m.meta?.skipped?.length && (
                    <details className="px-1 text-[11px] text-muted-foreground">
                      <summary className="cursor-pointer">Why some changes were skipped</summary>
                      <ul className="mt-1 list-disc pl-4">
                        {m.meta.skipped.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              ))}
              {sending && (
                <li className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" /> Building… <Elapsed />
                  <Button size="xs" variant="ghost" onClick={() => sending.abort.abort()}>
                    <Square /> Stop
                  </Button>
                </li>
              )}
            </ul>
            <div ref={listEnd} />
          </div>
          <form
            className="flex items-end gap-2 border-t p-3"
            onSubmit={(e) => {
              e.preventDefault();
              send(text);
            }}
          >
            <Textarea
              aria-label="Message the 3D agent"
              placeholder={count ? "Change something, or add more…" : "What should I build?"}
              value={text}
              maxLength={2000}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send(text);
                }
              }}
              className="max-h-40 min-h-10 resize-none"
              disabled={!!sending}
            />
            <Button type="submit" size="icon" aria-label="Send" disabled={!!sending || !text.trim()}>
              <ArrowUp />
            </Button>
          </form>
        </aside>

        {/* scene */}
        <section className="relative order-1 min-h-0 flex-1 md:order-2" aria-label="3D scene">
          <SceneView scene={design.scene} assets={assets} mode={mode} frameKey={frameKey} onWalkLock={setLocked} />
          {mode === "orbit" && (
            <p className="pointer-events-none absolute bottom-3 left-3 rounded-md bg-background/70 px-2 py-1 text-[11px] text-muted-foreground backdrop-blur">
              Drag to rotate · scroll to zoom · right-drag to pan
            </p>
          )}
          {mode === "walk" && !locked && (
            <div className="absolute inset-0 flex items-center justify-center bg-background/40 backdrop-blur-[2px]">
              <button id="studio3d-walk-start" type="button" className="flex flex-col items-center gap-2 rounded-xl border bg-background/90 px-6 py-4 text-sm shadow-lg transition-colors hover:border-primary/50">
                <Footprints className="size-6 text-primary" />
                <span className="font-medium">Click to walk</span>
                <span className="text-xs text-muted-foreground">W A S D or arrows to move · mouse to look · Shift to run · Space to jump · Esc to stop</span>
              </button>
            </div>
          )}
          {mode === "walk" && locked && <div aria-hidden className="pointer-events-none absolute top-1/2 left-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/80 ring-1 ring-black/40" />}
        </section>
      </div>
    </div>
  );
}

/** Seconds since it appeared. */
function Elapsed() {
  const [s, setS] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setS((v) => v + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return <span className="tabular-nums">{s} s</span>;
}
