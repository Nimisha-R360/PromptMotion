import { createContext, useContext } from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import { ApiError } from "@/lib/api";
import { studio3dApi } from "@/lib/studio3d-api";
import { allLookFiles } from "@backend/lib/studio3d/looks";
import { blankObject, combine, degreesOf, groupObjects, reparent, ungroup } from "@backend/lib/studio3d/scene-math";
import {
  DEFAULT_LIGHT,
  DEFAULT_MATERIAL,
  DEFAULT_SIZE,
  LIMITS,
  MY_ASSET,
  descendants,
  freshId,
  topmost,
  type AssetInfo,
  type Components,
  type CsgOp,
  type Design,
  type LightKind,
  type Media,
  type Scene,
  type SceneObject,
  type Shape,
  type Vec3,
} from "@backend/lib/studio3d/scene-types";

/**
 * 3D Studio · the open design: its scene, what is picked, undo and redo, and saving. Every change to the scene goes
 * through `change`, which records it for undo and saves it a moment later.
 */

export type Tool = "select" | "move" | "rotate" | "scale";
export type SaveState = "saved" | "dirty" | "saving" | "offline" | "stale";

/** What the view can do for the rest of the editor. */
export interface ViewHandle {
  /** where the user looks: new objects go there */
  centre(): Vec3;
  /** show these objects (none: everything) */
  frame(ids?: string[]): void;
  /** the view as a picture, without grid and handles (a data URL) */
  capture(): string;
  /** where the view is and where it looks */
  camera(): { position: Vec3; rotation: Vec3; fov: number };
  /** the drawn objects, for exporting */
  nodes(): Map<string, import("three").Object3D>;
}

export interface Editor {
  design: { id: string; title: string; version: number };
  scene: Scene;
  rev: number;
  picked: string[];
  past: Scene[];
  future: Scene[];
  save: SaveState;
  /** what stopped the last save */
  problem: string | null;
  /** the agent is working on the scene: nothing else may change it */
  locked: boolean;
  tool: Tool;
  /** snap to steps while moving, turning and sizing (0: off), metres */
  snap: number;
  assets: AssetInfo[];
  media: Media[];
  /** an animation shown at a moment, while editing it */
  preview: { id: string; t: number } | null;
  /** the panel under the view */
  dock: { kind: "script" | "animation"; id: string } | null;
  view: ViewHandle | null;

  /** Change the scene. Changes with the same `key` in quick succession are one step to undo. */
  change(fn: (s: Scene) => Scene, key?: string): void;
  update(ids: string[], fn: (o: SceneObject) => SceneObject, key?: string): void;
  setComponent<K extends keyof Components>(id: string, name: K, value: Components[K] | undefined, key?: string): void;
  undo(): void;
  redo(): void;
  pick(ids: string[], add?: boolean): void;
  add(o: Partial<SceneObject> & { name: string; components: Components }): string | null;
  addShape(shape: Shape): void;
  addLight(type: LightKind): void;
  addAsset(a: Pick<AssetInfo, "id" | "name" | "size">): void;
  remove(ids?: string[]): void;
  duplicate(): void;
  copy(): void;
  paste(): void;
  group(): void;
  ungroup(): void;
  combine(op: CsgOp): string | null;
  move(id: string, parent: string | null): string | null;
  /** take what the server has (after the agent, a restored version) */
  accept(d: Design, undoable: boolean): void;
  /** save now; resolves when the server has the scene as it is, throws when it doesn't */
  flush(): Promise<void>;
  saveVersion(name: string): Promise<void>;
  setMedia(fn: (m: Media[]) => Media[]): void;
}
export type EditorStore = StoreApi<Editor>;

const UNDO = 100;
const SAVE_AFTER = 900;
const RETRY = 5000;

let clipboard: SceneObject[] = [];

/** Copies of objects with everything in them, under new ids. */
export function copies(scene: Scene, source: SceneObject[], shift: Vec3): { objects: SceneObject[]; top: string[] } {
  const taken = new Set(scene.objects.map((o) => o.id));
  const ids = new Map<string, string>();
  for (const o of source) {
    const id = freshId(taken, o.name);
    taken.add(id);
    ids.set(o.id, id);
  }
  const exists = new Set(scene.objects.map((o) => o.id));
  const top: string[] = [];
  const objects = source.map((o): SceneObject => {
    const inside = o.parent !== null && ids.has(o.parent);
    const id = ids.get(o.id)!;
    if (!inside) top.push(id);
    const c = structuredClone(o);
    if (c.components.joint?.to) c.components.joint.to = ids.get(c.components.joint.to) ?? (exists.has(c.components.joint.to) ? c.components.joint.to : null);
    return {
      ...c,
      id,
      locked: false,
      parent: inside ? ids.get(o.parent!)! : o.parent && exists.has(o.parent) ? o.parent : null,
      position: inside ? c.position : (c.position.map((v, i) => v + shift[i]) as Vec3),
    };
  });
  return { objects, top };
}

export function createEditor(d: Design, assets: AssetInfo[], media: Media[]): EditorStore {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | null = null;
  /** the scene the server has */
  let stored = d.scene;
  let lastKey: { key: string; at: number } | null = null;

  const store = createStore<Editor>((set, get) => {
    const later = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => void get().flush().catch(() => undefined), ms);
    };
    /** a scene that isn't on the server yet */
    const put = (scene: Scene, more: Partial<Editor> = {}) => {
      const ids = new Set(scene.objects.map((o) => o.id));
      const { picked, dock, preview, save } = get();
      set({
        scene,
        picked: picked.every((id) => ids.has(id)) ? picked : picked.filter((id) => ids.has(id)),
        dock: dock && ids.has(dock.id) ? dock : null,
        preview: preview && ids.has(preview.id) ? preview : null,
        save: save === "stale" ? save : "dirty",
        ...more,
      });
      if (get().save !== "stale") later(SAVE_AFTER);
    };
    const once = async (version?: string) => {
      const { scene, rev, design } = get();
      if (scene === stored && version === undefined) return;
      set({ save: "saving" });
      try {
        const r = await studio3dApi.save(design.id, scene, rev, version);
        stored = scene;
        set((s) => ({ rev: r.rev, problem: null, save: s.scene === scene ? "saved" : "dirty", design: r.version ? { ...s.design, version: r.version } : s.design }));
      } catch (e) {
        const stale = e instanceof ApiError && e.code === "stale";
        set({ save: stale ? "stale" : "offline", problem: (e as Error).message });
        // the network may come back; a scene the server refuses would be refused again
        if (!stale && (!(e instanceof ApiError) || e.status === 0 || e.status >= 500 || e.status === 429)) later(RETRY);
        throw e;
      }
    };
    const sourceOf = (ids: string[]) => {
      const { scene } = get();
      const all = new Set(ids);
      for (const id of ids) for (const x of descendants(scene.objects, id)) all.add(x);
      return scene.objects.filter((o) => all.has(o.id));
    };
    const insert = (source: SceneObject[], shift: Vec3) => {
      const { scene } = get();
      if (!source.length || scene.objects.length + source.length > LIMITS.objects) return;
      const { objects, top } = copies(scene, source, shift);
      get().change((s) => ({ ...s, objects: [...s.objects, ...objects] }));
      set({ picked: top });
    };

    return {
      design: { id: d.id, title: d.title, version: d.version },
      scene: d.scene,
      rev: d.rev,
      picked: [],
      past: [],
      future: [],
      save: "saved",
      problem: null,
      locked: false,
      tool: "move",
      snap: 0,
      assets,
      media,
      preview: null,
      dock: null,
      view: null,

      change(fn, key) {
        const { scene, past, locked } = get();
        if (locked) return;
        const next = fn(scene);
        if (next === scene) return;
        const now = Date.now();
        const same = key !== undefined && lastKey?.key === key && now - lastKey.at < 1000 && past.length > 0;
        lastKey = key === undefined ? null : { key, at: now };
        put(next, { past: same ? past : [...past.slice(-UNDO + 1), scene], future: [] });
      },
      update(ids, fn, key) {
        const set_ = new Set(ids);
        get().change((s) => ({ ...s, objects: s.objects.map((o) => (set_.has(o.id) ? fn(o) : o)) }), key);
      },
      setComponent(id, name, value, key) {
        get().update(
          [id],
          (o) => {
            const components = { ...o.components };
            if (value === undefined) delete components[name];
            else components[name] = value;
            return { ...o, components };
          },
          key,
        );
      },
      undo() {
        const { past, future, scene, locked } = get();
        if (locked || !past.length) return;
        lastKey = null;
        put(past.at(-1)!, { past: past.slice(0, -1), future: [scene, ...future] });
      },
      redo() {
        const { past, future, scene, locked } = get();
        if (locked || !future.length) return;
        lastKey = null;
        put(future[0], { past: [...past, scene], future: future.slice(1) });
      },
      pick(ids, add) {
        const { picked, preview } = get();
        const next = !add ? ids : ids.every((id) => picked.includes(id)) ? picked.filter((id) => !ids.includes(id)) : [...new Set([...picked, ...ids])];
        set({ picked: next, preview: preview && next.includes(preview.id) ? preview : null });
      },
      add(o) {
        const { scene, view, locked } = get();
        if (locked || scene.objects.length >= LIMITS.objects) return null;
        const id = freshId(new Set(scene.objects.map((x) => x.id)), o.name);
        const made: SceneObject = { ...blankObject(id, o.name.slice(0, LIMITS.name)), position: view?.centre() ?? [0, 0, 0], ...o };
        get().change((s) => ({ ...s, objects: [...s.objects, { ...made, id }] }));
        set({ picked: [id] });
        return id;
      },
      addShape(shape) {
        const color = shape === "tree" ? "#4f7d3a" : shape === "pine" ? "#35603a" : DEFAULT_MATERIAL.color;
        get().add({ name: shape[0].toUpperCase() + shape.slice(1), components: { mesh: { shape, size: [...DEFAULT_SIZE[shape]] as Vec3 }, material: { ...DEFAULT_MATERIAL, color }, collider: {} } });
      },
      addLight(type) {
        const [x, , z] = get().view?.centre() ?? [0, 0, 0];
        get().add({ name: `${type[0].toUpperCase()}${type.slice(1)} light`, position: [x, 3, z], components: { light: { ...DEFAULT_LIGHT, type, castShadow: type !== "point" } } });
      },
      addAsset(a) {
        get().add({ name: a.name, components: { mesh: { shape: "model", asset: a.id, size: a.size }, collider: {} } });
      },
      remove(ids) {
        const { scene, picked } = get();
        const gone = new Set((ids ?? picked).filter((id) => !scene.objects.find((o) => o.id === id)?.locked));
        for (const id of [...gone]) for (const x of descendants(scene.objects, id)) gone.add(x);
        if (!gone.size) return;
        get().change((s) => ({
          ...s,
          objects: s.objects
            .filter((o) => !gone.has(o.id))
            .map((o) => (o.components.joint?.to && gone.has(o.components.joint.to) ? { ...o, components: { ...o.components, joint: { ...o.components.joint, to: null } } } : o)),
        }));
      },
      duplicate() {
        insert(sourceOf(get().picked), [0.5, 0, 0.5]);
      },
      copy() {
        const { picked } = get();
        if (picked.length) clipboard = structuredClone(sourceOf(picked));
      },
      paste() {
        insert(clipboard, [0.5, 0, 0.5]);
      },
      group() {
        const r = groupObjects(get().scene, get().picked);
        if (!r) return;
        get().change(() => r.scene);
        set({ picked: [r.id] });
      },
      ungroup() {
        const { scene, picked } = get();
        const inside = scene.objects.filter((o) => o.parent && picked.includes(o.parent)).map((o) => o.id);
        // only what is nothing but a group is taken apart
        const groups = picked.filter((id) => !Object.keys(scene.objects.find((o) => o.id === id)?.components ?? { x: 1 }).length);
        if (!groups.length) return;
        get().change((s) => groups.reduce((at, id) => ungroup(at, id), s));
        set({ picked: inside });
      },
      combine(op) {
        const r = combine(get().scene, get().picked, op);
        if (typeof r === "string") return r;
        get().change(() => r.scene);
        set({ picked: [r.id] });
        return null;
      },
      move(id, parent) {
        const { scene } = get();
        const o = scene.objects.find((x) => x.id === id);
        if (!o || o.parent === parent || id === parent) return null;
        if (parent && descendants(scene.objects, id).has(parent)) return "An object can't go inside something that is in it.";
        const parents = new Map(scene.objects.map((x) => [x.id, x.parent]));
        const depth = (at: string | null | undefined): number => (at ? 1 + depth(parents.get(at)) : 0);
        const own = Math.max(0, ...[...descendants(scene.objects, id)].map((x) => depth(x) - depth(id)));
        if (depth(parent) + 1 + own > LIMITS.depth) return `Objects can be at most ${LIMITS.depth} levels deep.`;
        get().change((s) => ({ ...s, objects: reparent(s.objects, id, parent) }));
        return null;
      },
      accept(next, undoable) {
        clearTimeout(timer);
        const { scene, past } = get();
        stored = next.scene;
        lastKey = null;
        const ids = new Set(next.scene.objects.map((o) => o.id));
        set((s) => ({
          scene: next.scene,
          rev: next.rev,
          design: { id: next.id, title: next.title, version: next.version },
          save: "saved",
          problem: null,
          past: undoable ? [...past.slice(-UNDO + 1), scene] : [],
          future: [],
          picked: s.picked.filter((id) => ids.has(id)),
          dock: s.dock && ids.has(s.dock.id) ? s.dock : null,
          preview: null,
        }));
      },
      async flush() {
        clearTimeout(timer);
        // one save at a time, until the server has the newest scene
        while (running) await running.catch(() => undefined);
        while (get().scene !== stored) {
          if (get().save === "stale") throw new Error(get().problem ?? "The design was changed somewhere else.");
          running = once().finally(() => (running = null));
          await running;
        }
      },
      async saveVersion(name) {
        clearTimeout(timer);
        while (running) await running.catch(() => undefined);
        running = once(name).finally(() => (running = null));
        await running;
      },
      setMedia: (fn) => set((s) => ({ media: fn(s.media) })),
    };
  });
  return store;
}

export const EditorContext = createContext<EditorStore | null>(null);
export function useEditorStore(): EditorStore {
  const s = useContext(EditorContext);
  if (!s) throw new Error("useEditor is used outside the 3D editor");
  return s;
}
export const useEditor = <T>(pick: (e: Editor) => T): T => useStore(useEditorStore(), pick);
/** the one picked object (null: none, or several) */
export const usePicked = (): SceneObject | null => useEditor((e) => (e.picked.length === 1 ? (e.scene.objects.find((o) => o.id === e.picked[0]) ?? null) : null));

/** Where every file a scene can use is. */
export function fileMap(assets: AssetInfo[], media: Media[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, file] of allLookFiles()) out[key] = `/api/3d/assets/${file}`;
  for (const a of assets) out[a.id] = a.url;
  for (const m of media) if (m.url) out[m.kind === "model" ? MY_ASSET + m.id : m.id] = m.url;
  return out;
}

export const round = (v: number) => Math.round(v * 1000) / 1000;
export const round3 = (v: { x: number; y: number; z: number }): Vec3 => [round(v.x), round(v.y), round(v.z)];
export { degreesOf, topmost };
