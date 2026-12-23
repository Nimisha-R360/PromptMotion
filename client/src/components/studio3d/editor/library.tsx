import { useMemo, useRef, useState } from "react";
import { Box, Download, Film, Image as ImageIcon, Loader2, Music, Search, Sparkles, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { studio3dApi } from "@/lib/studio3d-api";
import { cn } from "@/lib/utils";
import { MY_ASSET, filesUsed, type Media } from "@backend/lib/studio3d/scene-types";
import { useOpenMake } from "./make-context";
import { useEditor, useEditorStore, type EditorStore } from "./state";

/** 3D Studio · what can be put into the scene: the free models, and the user's own files. */

export const ACCEPT = ".glb,image/png,image/jpeg,image/webp,video/mp4,video/webm,video/quicktime,audio/mpeg,audio/wav,audio/ogg,audio/mp4";

/** Put one of the user's files into the scene: on what is picked, or as something new. */
export function placeMedia(store: EditorStore, m: Media) {
  const { picked, scene, add, addAsset, setComponent } = store.getState();
  const on = picked.length === 1 ? scene.objects.find((o) => o.id === picked[0]) : undefined;
  if (m.kind === "model") return addAsset({ id: MY_ASSET + m.id, name: m.name, size: m.size ?? [1, 1, 1] });
  if (m.kind === "audio") {
    const audio = { media: m.id, volume: 0.8, loop: true, autoplay: true, distance: on ? 15 : 0 };
    if (on) setComponent(on.id, "audio", audio);
    else add({ name: m.name, components: { audio } });
    return;
  }
  const map = { media: m.id, type: m.kind, repeat: [1, 1] as [number, number] };
  if (on?.components.mesh && on.components.mesh.shape !== "model") setComponent(on.id, "material", { ...(on.components.material ?? { preset: "matte", color: "#ffffff" }), map });
  // nothing to put it on: a screen or a poster of its own
  else add({ name: m.name, components: { mesh: { shape: "box", size: [3.2, 1.8, 0.05] }, material: { preset: "matte", color: "#ffffff", map }, collider: {} } });
}

export async function uploadFiles(store: EditorStore, files: File[], onProgress?: (text: string | null) => void): Promise<Media[]> {
  const out: Media[] = [];
  for (const [i, f] of files.entries()) {
    const label = files.length > 1 ? `${i + 1} of ${files.length}` : f.name;
    onProgress?.(`Uploading ${label}`);
    try {
      const m = await studio3dApi.upload(store.getState().design.id, f, (d) => onProgress?.(d < 1 ? `Uploading ${label}, ${Math.round(d * 100)}%` : `Checking ${label}`));
      store.getState().setMedia((all) => [m, ...all]);
      out.push(m);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  onProgress?.(null);
  return out;
}

export function Library() {
  const [tab, setTab] = useState<"free" | "mine">("free");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="grid shrink-0 grid-cols-2 gap-1 border-b p-2" role="tablist">
        {(["free", "mine"] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn("h-7 rounded-md text-xs", tab === t ? "bg-secondary font-medium" : "text-muted-foreground hover:bg-muted")}>
            {t === "free" ? "Free models" : "My files"}
          </button>
        ))}
      </div>
      {tab === "free" ? <FreeModels /> : <MyFiles />}
    </div>
  );
}

function FreeModels() {
  const store = useEditorStore();
  const assets = useEditor((e) => e.assets);
  const [find, setFind] = useState("");
  const groups = useMemo(() => {
    const words = find.toLowerCase().split(/\s+/).filter(Boolean);
    const out = new Map<string, typeof assets>();
    for (const a of assets) {
      const text = [a.name, a.category, ...a.tags].join(" ").toLowerCase();
      if (words.every((w) => text.includes(w))) out.set(a.category, [...(out.get(a.category) ?? []), a]);
    }
    return [...out];
  }, [assets, find]);
  return (
    <>
      <div className="relative shrink-0 border-b p-2">
        <Search className="absolute top-1/2 left-4 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input aria-label="Find a model" placeholder={`Find in ${assets.length} models`} value={find} onChange={(e) => setFind(e.target.value)} className="h-7 w-full rounded-md border bg-transparent pr-2 pl-7 text-xs outline-none focus-visible:border-ring" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2 [scrollbar-width:thin]">
        {!groups.length && <p className="p-1 text-xs text-muted-foreground">No model matches that.</p>}
        {groups.map(([category, list]) => (
          <section key={category} className="mb-3">
            <h3 className="mb-1 px-1 text-xs font-medium capitalize">{category}</h3>
            <ul>
              {list.map((a) => (
                <li key={a.id}>
                  <button type="button" title={`${a.source} · ${a.license}`} onClick={() => store.getState().addAsset(a)} className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-muted">
                    <Box className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{a.name}</span>
                    <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">{a.size.map((v) => Math.round(v * 10) / 10).join(" × ")} m</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}

const ICON = { image: ImageIcon, video: Film, model: Box, audio: Music };

function MyFiles() {
  const store = useEditorStore();
  const media = useEditor((e) => e.media);
  const scene = useEditor((e) => e.scene);
  const openMake = useOpenMake();
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [sure, setSure] = useState<string | null>(null);
  const used = useMemo(() => new Set(filesUsed(scene).media), [scene]);

  const remove = async (m: Media) => {
    if (sure !== m.id) return setSure(m.id);
    setSure(null);
    try {
      await studio3dApi.removeMedia(m.id);
      store.getState().setMedia((all) => all.filter((x) => x.id !== m.id));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <>
      <div className="grid shrink-0 grid-cols-2 gap-1 border-b p-2">
        <Button size="sm" variant="outline" disabled={!!progress} onClick={() => input.current?.click()}>
          <Upload /> Upload
        </Button>
        <Button size="sm" variant="outline" onClick={() => openMake({ make: "model" })}>
          <Sparkles /> Make with AI
        </Button>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept={ACCEPT}
          onChange={async (e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            await uploadFiles(store, files, setProgress);
          }}
        />
        {progress && (
          <p className="col-span-2 flex items-center gap-1.5 truncate text-xs text-muted-foreground" role="status">
            <Loader2 className="size-3 shrink-0 animate-spin" /> {progress}
          </p>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2 [scrollbar-width:thin]">
        {!media.length && <p className="p-1 text-xs text-muted-foreground">Upload .glb models, pictures, clips and sounds (up to 50 MB each), or make them with AI. Then click one to put it into the scene.</p>}
        <ul className="flex flex-col gap-0.5">
          {media.map((m) => {
            const I = ICON[m.kind];
            return (
              <li key={m.id} className="group flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-muted">
                <button type="button" disabled={m.status !== "done"} onClick={() => placeMedia(store, m)} className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs">
                  {m.status === "running" ? (
                    <Loader2 className="size-9 shrink-0 animate-spin p-2.5 text-muted-foreground" />
                  ) : m.kind === "image" && m.url ? (
                    <img src={m.url} alt="" loading="lazy" className="size-9 shrink-0 rounded object-cover" />
                  ) : (
                    <I className="size-9 shrink-0 rounded bg-muted p-2.5 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{m.name}</span>
                    <span className={cn("block truncate text-[10px] text-muted-foreground", m.status === "failed" && "text-destructive")} title={m.error ?? undefined}>
                      {m.status === "running" ? (m.stage ?? "Being made") : m.status === "failed" ? (m.error ?? "It failed") : `${(m.bytes / 1048576).toFixed(1)} MB${used.has(m.id) ? " · in this scene" : ""}`}
                    </span>
                  </span>
                </button>
                {m.url && (
                  <a href={`${m.url}?download`} aria-label={`Download ${m.name}`} title="Download" className="rounded p-1 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100">
                    <Download className="size-3.5" />
                  </a>
                )}
                {m.status !== "running" && (
                  <button type="button" aria-label={`Delete ${m.name}`} title={used.has(m.id) ? "This scene uses it" : "Delete"} onClick={() => void remove(m)} onBlur={() => setSure(null)} className={cn("rounded p-1 text-muted-foreground hover:text-destructive focus-visible:opacity-100", sure === m.id ? "text-xs text-destructive" : "opacity-0 group-hover:opacity-100")}>
                    {sure === m.id ? (used.has(m.id) ? "In use. Delete?" : "Delete?") : <Trash2 className="size-3.5" />}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}
