import { useMemo, useRef, useState } from "react";
import { Box, Camera, ChevronRight, Eye, EyeOff, Folder, Lightbulb, Lock, LockOpen, Search, Shapes, Sparkles, Volume2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { kindOf, type SceneObject } from "@backend/lib/studio3d/scene-types";
import { useEditor, useEditorStore } from "./state";

/** 3D Studio · the scene's objects as a tree: pick, rename, hide, lock, and drag one into another. */

function Icon({ o }: { o: SceneObject }) {
  const c = o.components;
  const kind = kindOf(o);
  const I = kind === "asset" ? Box : c.mesh ? Shapes : c.light ? Lightbulb : c.camera ? Camera : c.particles ? Sparkles : c.audio ? Volume2 : Folder;
  return <I className="size-3.5 shrink-0 text-muted-foreground" />;
}

export function Hierarchy() {
  const store = useEditorStore();
  const objects = useEditor((e) => e.scene.objects);
  const picked = useEditor((e) => e.picked);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [find, setFind] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const dragged = useRef<string | null>(null);

  const rows = useMemo(() => {
    const q = find.trim().toLowerCase();
    if (q) return objects.filter((o) => o.name.toLowerCase().includes(q)).map((o) => ({ o, depth: 0, children: false }));
    const kids = new Map<string | null, SceneObject[]>();
    for (const o of objects) kids.set(o.parent, [...(kids.get(o.parent) ?? []), o]);
    const out: { o: SceneObject; depth: number; children: boolean }[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const o of kids.get(parent) ?? []) {
        const children = kids.has(o.id);
        out.push({ o, depth, children });
        if (children && !closed.has(o.id)) walk(o.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [objects, closed, find]);

  const drop = (parent: string | null) => {
    setOver(null);
    const id = dragged.current;
    dragged.current = null;
    if (!id) return;
    const why = store.getState().move(id, parent);
    if (why) toast.error(why);
  };
  const pick = (id: string, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
    const { picked, pick } = store.getState();
    const last = rows.findIndex((r) => r.o.id === picked.at(-1));
    const at = rows.findIndex((r) => r.o.id === id);
    if (e.shiftKey && last >= 0) pick(rows.slice(Math.min(last, at), Math.max(last, at) + 1).map((r) => r.o.id));
    else pick([id], e.ctrlKey || e.metaKey);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="relative shrink-0 border-b p-2">
        <Search className="absolute top-1/2 left-4 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input aria-label="Find an object" placeholder={`Find in ${objects.length} object${objects.length === 1 ? "" : "s"}`} value={find} onChange={(e) => setFind(e.target.value)} className="h-7 w-full rounded-md border bg-transparent pr-2 pl-7 text-xs outline-none focus-visible:border-ring" />
      </div>
      <div
        className={cn("min-h-0 flex-1 overflow-y-auto py-1 [scrollbar-width:thin]", over === "" && "bg-accent/40")}
        onDragOver={(e) => {
          if (!dragged.current) return;
          e.preventDefault();
          setOver("");
        }}
        onDrop={() => drop(null)}
        onDragLeave={() => setOver(null)}
      >
        {!objects.length && <p className="p-3 text-xs text-muted-foreground">Nothing in the scene yet. Add something above the view, or ask in the chat.</p>}
        <ul role="tree" aria-label="Objects" aria-multiselectable>
          {rows.map(({ o, depth, children }) => {
            const on = picked.includes(o.id);
            const open = !closed.has(o.id);
            return (
              <li
                key={o.id}
                role="treeitem"
                aria-selected={on}
                aria-expanded={children ? open : undefined}
                aria-level={depth + 1}
                draggable={renaming !== o.id}
                onDragStart={(e) => {
                  dragged.current = o.id;
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", o.name);
                }}
                onDragEnd={() => {
                  dragged.current = null;
                  setOver(null);
                }}
                onDragOver={(e) => {
                  if (!dragged.current) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setOver(o.id);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  drop(o.id);
                }}
                className={cn("group flex h-7 items-center gap-1 pr-1.5 text-xs", on ? "bg-primary/15" : "hover:bg-muted/60", over === o.id && "ring-1 ring-primary ring-inset", !o.visible && "opacity-55")}
                style={{ paddingLeft: 6 + depth * 14 }}
              >
                {children && !find ? (
                  <button
                    type="button"
                    aria-label={open ? "Close" : "Open"}
                    className="rounded p-0.5 hover:bg-muted"
                    onClick={() =>
                      setClosed((s) => {
                        const next = new Set(s);
                        if (!next.delete(o.id)) next.add(o.id);
                        return next;
                      })
                    }
                  >
                    <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
                  </button>
                ) : (
                  <span className="w-4 shrink-0" />
                )}
                <Icon o={o} />
                {renaming === o.id ? (
                  <input
                    aria-label="Name"
                    autoFocus
                    defaultValue={o.name}
                    maxLength={60}
                    className="h-5 min-w-0 flex-1 rounded border bg-background px-1 outline-none"
                    onFocus={(e) => e.target.select()}
                    onBlur={(e) => {
                      const name = e.target.value.trim();
                      setRenaming(null);
                      if (name && name !== o.name) store.getState().update([o.id], (x) => ({ ...x, name }));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                      if (e.key === "Escape") setRenaming(null);
                    }}
                  />
                ) : (
                  <button type="button" className="h-full min-w-0 flex-1 truncate text-left outline-none focus-visible:underline" onClick={(e) => pick(o.id, e)} onDoubleClick={() => setRenaming(o.id)} onKeyDown={(e) => e.key === "F2" && setRenaming(o.id)}>
                    {o.name}
                  </button>
                )}
                <button
                  type="button"
                  aria-label={o.locked ? `Unlock ${o.name}` : `Lock ${o.name}`}
                  className={cn("rounded p-0.5 text-muted-foreground hover:text-foreground", !o.locked && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
                  onClick={() => store.getState().update([o.id], (x) => ({ ...x, locked: !x.locked }))}
                >
                  {o.locked ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
                </button>
                <button
                  type="button"
                  aria-label={o.visible ? `Hide ${o.name}` : `Show ${o.name}`}
                  className={cn("rounded p-0.5 text-muted-foreground hover:text-foreground", o.visible && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
                  onClick={() => store.getState().update([o.id], (x) => ({ ...x, visible: !x.visible }))}
                >
                  {o.visible ? <Eye className="size-3" /> : <EyeOff className="size-3" />}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
