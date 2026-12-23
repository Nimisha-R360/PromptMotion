import { surfaceOf } from "./looks";
import { blankObject, boxAround, fromWorld, inWorld, quatOf, worldTransforms, type Box, type Transform } from "./scene-math";
import { DEFAULT_LIGHT, LIMITS, freshId, newBehaviour, type Csg, type Scene, type SceneObject, type Vec3 } from "./scene-types";

/**
 * 3D Studio · the check of what the agent built, by rules (no model, no cost):
 *  - `tidy` puts right what has one obvious answer: a door that doesn't open, a window in an uncut wall, a lamp without
 *    light, furniture stuck in a wall, things a little above or in what they stand on; and gives things their use.
 *  - `findFaults` lists what needs a decision, in words the agent can act on.
 * Both look only at the objects a chat turn added or changed.
 */

export interface Fault {
  /** the same fault has the same key before and after a change */
  key: string;
  text: string;
  /** the objects it is about */
  ids: string[];
  /** something can't be used or is missing (not only out of place) */
  serious?: boolean;
}
/** something the user asked for, by the name its objects have */
export interface Wanted {
  item: string;
  count: number;
}

// ───────────── what things are, by their names ─────────────

const DOOR = /\b(door|gate)s?\b/i;
const NOT_DOOR = /door ?(way|frame|handle|knob|mat|step|bell|arch)|\b(post|pillar|frame|handle|knob|mat|locked|fake|sign|light|lamp|wall|arch)\b/i;
const CUTTER = /\b(door ?way|opening|cut ?out|hole)\b/i;
const WINDOW = /window/i;
const NOT_WINDOW = /\b(frame|sill|box|curtain|blind|shutter|seat)\b/i;
const WALL = /\bwalls?\b/i;
const NOT_WALL = /\bwalls?\b ?(art|clock|lamp|light|shelf|picture|hanging|decor|tile|mirror)|tiles?\b/i;
const SEAT = /sofa|couch|chair|stool|bench|lounger|ottoman|\bbeds?\b/i;
const NOT_SEAT = /\b(legs?|cushions?|pillows?|back|arms?|rest|mattress|blanket|frame|light|lamp|flower|garden bed|side|table|desk|set|rug|cover|headboard|roof|floor|wall|curtain|cabinet|mirror)\b/i;
const LAMP = /\blamps?\b|\blights?\b|chandelier|lantern|pendant|sconce/i;
const NOT_LAMP = /\b(post|pole|shade|base|stand|cord|cable|switch|window|sky|sky ?light|traffic|roof|wall$)\b|lamp ?table/i;
const SCREEN = /\btv\b|television|\bmonitor\b/i;
const NOT_SCREEN = /console|stand|cabinet|unit|table|bench|remote|wall$/i;
const FURNITURE = /sofa|couch|chair|stool|bench|ottoman|lounger|table|desk|\bbeds?\b|nightstand|dresser|drawer|wardrobe|cabinet|console|shel(f|ves)|bookcase|counter|island|stove|oven|fridge|refrigerator|washing machine|dishwasher|toilet|bath ?tub|washbasin|\bsink\b|commode/i;
const NOT_FURNITURE = /\b(walls?|floor|roof|ceiling|window|doors?|path|lawn|rug|carpet|lamp|light|curtain|mirror|picture|pillows?|mattress|cushions?|blanket|legs?|back|base|arms?|top|vase|bowl|pot|flower|frame ?art)\b/i;
const SURFACE = /table|desk|counter|island|nightstand|console|dresser|drawer|cabinet/i;
const ON_FLOOR = /stove|oven|fridge|refrigerator|washing machine|dishwasher|toilet|bath ?tub|\bbeds?\b|sofa|couch|wardrobe|arm ?chair/i;
const HUNG = /chandelier|pendant|ceiling|hanging|\bwall|picture|painting|mirror|\blight\b|curtain|window|clock|\btv\b|television|screen|frame|sconce|sign|roof|overhang|beam|balcon|bird|cloud|drone|plane|handle|knob/i;
const OUTDOOR = /tree|pine|bush|hedge|shrub/i;

const nameOf = (o: SceneObject) => `${o.name} ${(o.components.mesh?.asset ?? "").replace(/^ph-/, "").replace(/_/g, " ")}`;
const is = (o: SceneObject, yes: RegExp, no?: RegExp) => {
  // "bedroom chair" is about a chair, not a bed
  const name = o.name.replace(/\bbed ?(room|side)\b/gi, "");
  return yes.test(name) && !no?.test(name);
};
const isFurniture = (o: SceneObject) => !!o.components.mesh && is(o, FURNITURE, NOT_FURNITURE);
const busyAlready = (o: SceneObject) => !!(o.components.behaviours?.length || o.components.script || o.components.animation);
const solid = (o: SceneObject) => !!o.components.mesh && !!o.components.collider && o.visible;
const opens = (o: SceneObject) => !!o.components.behaviours?.some((b) => b.type === "door");

// ───────────── where things are ─────────────

interface Placed {
  o: SceneObject;
  t: Transform;
  box: Box;
}
function place(scene: Scene): Map<string, Placed> {
  const world = worldTransforms(scene.objects);
  const out = new Map<string, Placed>();
  for (const o of scene.objects) {
    if (!o.components.mesh || !o.visible) continue;
    const t = world.get(o.id)!;
    out.set(o.id, { o, t, box: boxAround(o.components.mesh.size, t) });
  }
  return out;
}

function inShape(shape: string, size: Vec3, p: Vec3, csg?: Csg, csgSize?: Vec3): boolean {
  const [x, y, z] = [p[0] / size[0], p[1] / size[1], p[2] / size[2]];
  if (Math.abs(x) > 0.5 || y < 0 || y > 1 || Math.abs(z) > 0.5) return false;
  if (shape === "cylinder") return Math.hypot(x, z) <= 0.5;
  if (shape === "cone") return Math.hypot(x, z) <= 0.5 * (1 - y);
  if (shape === "sphere") return Math.hypot(x, y - 0.5, z) <= 0.5;
  if (shape === "tree" || shape === "pine") return Math.hypot(x, z) <= 0.06;
  if (shape === "ramp") return y <= z + 0.5;
  if (shape !== "csg" || !csg || !csgSize) return true;
  const q = p.map((v, i) => (v / size[i]) * csgSize[i]) as Vec3;
  const inPart = (c: Csg["parts"][number]) => inShape(c.shape, c.size, fromWorld({ position: c.position, rotation: quatOf(c.rotation), scale: [1, 1, 1] }, { position: q, rotation: [0, 0, 0, 1], scale: [1, 1, 1] }).position, c.csg, c.csgSize);
  if (csg.op === "join") return csg.parts.some(inPart);
  if (csg.op === "cut") return inPart(csg.parts[0]) && !csg.parts.slice(1).some(inPart);
  return csg.parts.every(inPart);
}
const toLocal = (a: Placed, p: Vec3): Vec3 => fromWorld(a.t, { position: p, rotation: [0, 0, 0, 1], scale: [1, 1, 1] }).position;
const toWorld = (a: Placed, p: Vec3): Vec3 => inWorld(a.t, { position: p, rotation: [0, 0, 0, 1], scale: [1, 1, 1] }).position;
/** whether a point is in the matter of an object (a hole in a wall isn't) */
function holds(a: Placed, p: Vec3): boolean {
  for (let i = 0; i < 3; i++) if (p[i] < a.box.min[i] || p[i] > a.box.max[i]) return false;
  const m = a.o.components.mesh!;
  return inShape(m.shape, m.size, toLocal(a, p), m.csg, m.csgSize);
}
const meet = (a: Box, b: Box, by = 0) => [0, 1, 2].every((i) => a.min[i] < b.max[i] + by && b.min[i] < a.max[i] + by);
const AT = [0.1, 0.3, 0.5, 0.7, 0.9];
const samples = (a: Placed): Vec3[] => {
  const [w, h, d] = a.o.components.mesh!.size;
  return AT.flatMap((x) => AT.flatMap((z) => [0.2, 0.5, 0.8].map((y) => toWorld(a, [(x - 0.5) * w, y * h, (z - 0.5) * d]))));
};
/** how much of `a` is inside `b`, 0 to 1 */
const share = (a: Placed, b: Placed) => (meet(a.box, b.box) ? samples(a).filter((p) => holds(b, p)).length / 75 : 0);
const volume = (b: Box) => [0, 1, 2].reduce((v, i) => v * (b.max[i] - b.min[i]), 1);
const middle = (b: Box): Vec3 => b.min.map((v, i) => (v + b.max[i]) / 2) as Vec3;
const extent = (b: Box): Vec3 => b.max.map((v, i) => v - b.min[i]) as Vec3;

/** a standing slab a door or window can be cut into */
function isWall(a: Placed): boolean {
  const m = a.o.components.mesh!;
  if (!(m.shape === "box" || (m.shape === "csg" && m.csg?.op === "cut")) || !solid(a.o) || opens(a.o)) return false;
  if (a.o.components.material?.preset === "glass" || NOT_WALL.test(a.o.name) || DOOR.test(a.o.name) || WINDOW.test(a.o.name)) return false;
  const [w, h, d] = m.size.map((v, i) => v * a.t.scale[i]);
  return h >= 1.8 && Math.min(w, d) <= 0.6 && Math.max(w, d) >= 1 && (WALL.test(a.o.name) || Math.max(w, d) >= 2);
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const at = (p: Vec3) => `[${p.map(r1).join(", ")}]`;

// ───────────── putting right ─────────────

/** `ids`: the objects to look at (null: all of them). Returns a new scene and what was done, in plain words. */
export function tidy(scene: Scene, ids: ReadonlySet<string> | null = null): { scene: Scene; done: string[] } {
  const s = structuredClone(scene);
  const done = new Map<string, number>();
  const did = (what: string) => done.set(what, (done.get(what) ?? 0) + 1);
  const mine = (o: SceneObject) => !ids || ids.has(o.id);
  let where = place(s);
  const again = () => (where = place(s));
  const use = (o: SceneObject, type: "door" | "seat" | "switch", params: Record<string, string | number>) => {
    const b = newBehaviour(type);
    Object.assign(b.params, params);
    o.components.behaviours = [...(o.components.behaviours ?? []), b];
  };
  const shift = (o: SceneObject, by: Vec3) => {
    const parent = o.parent ? worldTransforms(s.objects).get(o.parent)! : null;
    const local = parent ? fromWorld({ ...parent, position: [0, 0, 0] }, { position: by, rotation: [0, 0, 0, 1], scale: [1, 1, 1] }).position : by;
    o.position = o.position.map((v, i) => Math.round((v + local[i]) * 1000) / 1000) as Vec3;
  };
  /** cut a hole the size of `a` (and a bit) through a wall */
  const cut = (wall: Placed, a: Placed, more: Vec3): boolean => {
    const m = wall.o.components.mesh!;
    const flat = m.csg && m.csgSize?.every((v, i) => Math.abs(v - m.size[i]) < 0.002);
    const csg: Csg = m.shape === "csg" && flat ? m.csg! : { op: "cut", parts: [m.shape === "csg" ? { shape: "csg", size: m.size, position: [0, 0, 0], rotation: [0, 0, 0], csg: m.csg, csgSize: m.csgSize } : { shape: "box", size: m.size, position: [0, 0, 0], rotation: [0, 0, 0] }] };
    if (csg.parts.length >= LIMITS.csgParts) return false;
    // the hole along the wall's own axes
    const inner = boxAround(a.o.components.mesh!.size, fromWorld(wall.t, a.t));
    const thin = m.size[0] < m.size[2] ? 0 : 2;
    const size = extent(inner).map((v, i) => (i === thin ? m.size[thin] * 2 + 0.2 : v + more[i === 1 ? 1 : 0])) as Vec3;
    const c = middle(inner);
    const position: Vec3 = [thin === 0 ? 0 : c[0], inner.min[1], thin === 2 ? 0 : c[2]];
    // a hole that starts at the wall's foot goes all the way down
    if (position[1] < 0.05) [position[1], size[1]] = [-0.05, size[1] + position[1] + 0.05];
    wall.o.components.mesh = { shape: "csg", size: m.size, csg: { op: "cut", parts: [...csg.parts, { shape: "box", size, position, rotation: [0, 0, 0] }] }, csgSize: m.size };
    return true;
  };
  /** the wall that fills the place where `a` is */
  const filled = (a: Placed) => {
    const c = middle(a.box);
    return [...where.values()].filter((w) => w.o.id !== a.o.id && isWall(w) && meet(a.box, w.box) && (holds(w, c) || holds(w, [c[0], a.box.min[1] + 0.3, c[2]])));
  };

  // boxes meant as holes that were left standing in the doorway
  for (const o of [...s.objects]) {
    const a = where.get(o.id);
    if (!a || !mine(o) || !is(o, CUTTER, /frame|arch|light|sign/i) || o.components.mesh!.shape !== "box" || busyAlready(o) || s.objects.some((x) => x.parent === o.id)) continue;
    const walls = [...where.values()].filter((w) => w.o.id !== o.id && isWall(w) && meet(a.box, w.box));
    if (!walls.length) continue;
    for (const w of filled(a)) cut(w, a, [0, 0, 0]);
    s.objects = s.objects.filter((x) => x.id !== o.id);
    again();
    did("cleared a blocked doorway");
  }

  for (const o of s.objects) {
    const a = where.get(o.id);
    if (!a || !mine(o)) continue;
    const [w, h, d] = extent(boxAround(o.components.mesh!.size, { ...a.t, rotation: [0, 0, 0, 1], position: [0, 0, 0] }));
    const wide = Math.max(w, d);
    if (is(o, DOOR, NOT_DOOR) && h >= 0.8 && h <= 6 && wide >= 0.5 && wide <= 8 && Math.min(w, d) <= 0.35) {
      if (!busyAlready(o) && !s.objects.some((x) => x.parent === o.parent && x.parent && opens(x) && x.id === o.id)) {
        const style = /garage|shutter|roll/i.test(nameOf(o)) ? "lift" : /slid|patio/i.test(nameOf(o)) || wide > 2.6 ? "slide" : "swing away";
        use(o, "door", { opens: "near", style, range: Math.max(2, Math.min(5, wide + 1)) });
        did("made a door open");
      }
      for (const wall of filled(a)) if (cut(wall, a, [0.06, 0.04, 0])) did("cut a doorway");
      again();
    } else if ((is(o, WINDOW, NOT_WINDOW) || (o.components.material?.preset === "glass" && /glass|glazing/i.test(o.name) && !/table|door|railing|shower|vase|wine|cup/i.test(o.name))) && o.components.mesh!.shape === "box" && Math.min(w, d) <= 0.5) {
      const walls = filled(a);
      for (const wall of walls) if (cut(wall, a, [0, 0, 0])) did("cut a window into its wall");
      if (walls.length) again();
    }
  }

  // water: something to get into, not a block
  for (const o of s.objects) {
    const { mesh, material: m } = o.components;
    if (!mesh || !m || !mine(o) || !o.components.collider || mesh.shape === "model") continue;
    if (surfaceOf(m.preset, o.name, m.color, mesh.shape) !== "water") continue;
    delete o.components.collider;
    did("made water something you can step into");
  }

  // furniture that sticks into a wall comes out of it, with what stands on it
  for (const o of s.objects) {
    const a = where.get(o.id);
    if (!a || !mine(o) || !isFurniture(o)) continue;
    for (const wall of [...where.values()].filter((w) => isWall(w) && w.o.id !== o.id && w.o.parent !== o.id)) {
      const now = where.get(o.id)!;
      if (!meet(now.box, wall.box, -0.03) || !samples(now).some((p) => holds(wall, p))) continue;
      const size = extent(wall.box);
      const i = size[0] < size[2] ? 0 : 2;
      if (size[i] > 0.6) continue;
      const side = middle(now.box)[i] >= middle(wall.box)[i] ? 1 : -1;
      const by = side > 0 ? wall.box.max[i] - now.box.min[i] + 0.02 : wall.box.min[i] - now.box.max[i] - 0.02;
      if (Math.abs(by) > 0.5) continue;
      const move: Vec3 = i === 0 ? [by, 0, 0] : [0, 0, by];
      const riders = s.objects.filter((x) => {
        const r = where.get(x.id);
        if (!r || x.id === o.id || x.parent === o.id || isWall(r)) return false;
        const c = middle(r.box);
        return c[0] > now.box.min[0] && c[0] < now.box.max[0] && c[2] > now.box.min[2] && c[2] < now.box.max[2] && r.box.min[1] > now.box.min[1] + 0.2 && r.box.min[1] < now.box.max[1] + 0.1 && volume(r.box) < volume(now.box);
      });
      for (const x of [o, ...riders.filter((r) => !riders.some((p) => p.id === r.parent))]) shift(x, move);
      again();
      did("moved furniture out of a wall");
    }
  }

  // small things a little above, or a little in, what they stand on; lamps that go through the ceiling
  for (const o of s.objects) {
    const a = where.get(o.id);
    if (!a || !mine(o)) continue;
    if (/chandelier|ceiling|pendant/i.test(o.name) && !FURNITURE.test(o.name)) {
      const c = middle(a.box);
      const roof = [...where.values()].filter((r) => /roof|ceiling$|ceiling slab|storey|floor/i.test(r.o.name) && r.o.id !== o.id && r.box.min[1] > 1.8 && c[0] > r.box.min[0] && c[0] < r.box.max[0] && c[2] > r.box.min[2] && c[2] < r.box.max[2] && a.box.max[1] > r.box.min[1] + 0.02 && a.box.min[1] < r.box.max[1] + 0.3);
      const low = Math.min(...roof.map((r) => r.box.min[1]));
      if (roof.length) {
        shift(o, [0, low - a.box.max[1], 0]);
        again();
        did("hung a ceiling lamp under the ceiling");
      }
      continue;
    }
    if (HUNG.test(o.name) || OUTDOOR.test(o.name) || WALL.test(o.name) || o.components.light || o.components.behaviours?.some((b) => b.type !== "switch" && b.type !== "seat") || volume(a.box) > 0.6) continue;
    const under = support(where, a);
    if (!under || !SURFACE.test(under.o.name) || under.o.id === o.parent) continue;
    const gap = a.box.min[1] - under.box.max[1];
    if (Math.abs(gap) < 0.015 || gap > 0.35 || gap < -0.2) continue;
    shift(o, [0, -gap, 0]);
    again();
    did("set an object down on what it stands on");
  }

  // lamps give light; the highest part of a lamp is the one that does
  let lights = s.objects.filter((o) => o.components.light).length;
  const lamps = s.objects.filter((o) => mine(o) && where.has(o.id) && is(o, LAMP, NOT_LAMP) && !o.components.light).sort((x, y) => Number(/ceiling|chandelier|pendant/i.test(y.name)) - Number(/ceiling|chandelier|pendant/i.test(x.name)) || where.get(y.id)!.box.max[1] - where.get(x.id)!.box.max[1]);
  for (const o of lamps) {
    if (lights >= 14 || s.objects.length >= LIMITS.objects) break;
    const a = where.get(o.id)!;
    const world = worldTransforms(s.objects);
    const c = middle(a.box);
    if (s.objects.some((x) => x.components.light && Math.hypot(world.get(x.id)!.position[0] - c[0], world.get(x.id)!.position[2] - c[2]) < 0.6 && Math.abs(world.get(x.id)!.position[1] - c[1]) < 2)) continue;
    const high = /ceiling|chandelier|pendant|street/i.test(o.name);
    const light = { ...DEFAULT_LIGHT, intensity: high ? 12 : 4, distance: high ? 10 : 6 };
    const [, h] = o.components.mesh!.size;
    if (o.components.material?.preset === "emissive" && o.components.mesh!.shape !== "model") o.components.light = light;
    else {
      const bulb = blankObject(freshId(new Set(s.objects.map((x) => x.id)), `${o.name} bulb`), `${o.name} bulb`.slice(0, LIMITS.name));
      s.objects.push({ ...bulb, parent: o.id, position: [0, Math.round(h * (high ? 0.2 : 0.85) * 1000) / 1000, 0], components: { light } });
    }
    lights++;
    did("gave a lamp its light");
  }

  // the use things have in real life
  for (const o of s.objects) {
    const m = o.components.mesh;
    if (!mine(o) || !m || busyAlready(o) || o.components.body?.type === "dynamic") continue;
    const [w, h, d] = m.size;
    if (is(o, SEAT, NOT_SEAT) && h <= 2.2 && Math.max(w, d) >= 0.3 && Math.max(w, d) <= 4) {
      use(o, "seat", { height: Math.round((/stool/i.test(o.name) ? Math.min(h, 0.8) : /\bbed/i.test(o.name) ? Math.min(h, 0.6) : Math.min(h, 0.45)) * 100) / 100 });
      did("made a seat you can sit on");
    } else if ((is(o, SCREEN, NOT_SCREEN) && m.shape !== "model" && !o.components.material?.map) || (is(o, LAMP, /street|traffic|ceiling|chandelier|pendant/i) && (o.components.light || s.objects.some((x) => x.parent === o.id && x.components.light)))) {
      use(o, "switch", { starts: SCREEN.test(o.name) ? "off" : "on" });
      did("made something you can switch on and off");
    }
  }
  return { scene: s, done: [...done].map(([what, n]) => (n > 1 ? `${what} (${n}×)` : what)) };
}

/** what an object stands on: the highest thing under its middle, not far above its foot */
function support(where: Map<string, Placed>, a: Placed): Placed | null {
  const c = middle(a.box);
  let best: Placed | null = null;
  for (const b of where.values()) {
    if (b.o.id === a.o.id || b.o.parent === a.o.id || OUTDOOR.test(b.o.name)) continue;
    if (c[0] < b.box.min[0] || c[0] > b.box.max[0] || c[2] < b.box.min[2] || c[2] > b.box.max[2]) continue;
    if (b.box.max[1] > a.box.min[1] + 0.2 || b.box.min[1] >= a.box.min[1]) continue;
    if (!best || b.box.max[1] > best.box.max[1]) best = b;
  }
  return best;
}

// ───────────── finding faults ─────────────

const flatWord = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/(ies|es|s)$/, "");
/** how many of something there are: objects with all its words in their name or in their model's name */
export function countOf(scene: Scene, item: string): number {
  const want = item.toLowerCase().match(/[a-z0-9]+/g)?.map(flatWord).filter(Boolean) ?? [];
  if (!want.length) return Infinity;
  const hit = scene.objects.filter((o) => {
    const name = flatWord(nameOf(o)) + "|" + nameOf(o).toLowerCase().replace(/[^a-z0-9]/g, "");
    return want.every((w) => name.includes(w));
  });
  const ids = new Set(hit.map((o) => o.id));
  // a group and its parts, all with the name, are one thing
  return hit.filter((o) => !o.parent || !ids.has(o.parent)).length;
}

export function findFaults(scene: Scene, wanted: Wanted[] = []): Fault[] {
  const where = place(scene);
  const all = [...where.values()];
  const faults: Fault[] = [];
  const add = (kind: string, ids: string[], text: string, serious = false) => faults.push({ key: `${kind}:${[...ids].sort().join("+")}`, text, ids, serious });
  const id = (a: Placed) => `"${a.o.name}" (${a.o.id})`;

  for (const { item, count } of wanted) {
    const n = countOf(scene, item);
    if (n < count) faults.push({ key: `missing:${flatWord(item)}`, ids: [], serious: true, text: n ? `The user asked for ${count} × ${item}; there are ${n}. Add the rest.` : `The user asked for ${count > 1 ? `${count} × ` : ""}${item}; there is none (by name). Add it.` });
  }

  const furniture = all.filter((a) => isFurniture(a.o));
  for (const a of furniture) {
    const [w, h, d] = extent(boxAround(a.o.components.mesh!.size, { ...a.t, rotation: [0, 0, 0, 1], position: [0, 0, 0] }));
    const wide = Math.max(w, d);
    const bad = (needs: string) => add("size", [a.o.id], `${id(a)} is ${r1(w)} x ${r1(h)} x ${r1(d)} m: ${needs}. Give it a realistic size${a.o.components.mesh!.asset ? " (leave size out for the model's natural size)" : ""}.`);
    if (is(a.o, /\bbed\b/i, /side|room|flower|dog|cat/i) && (wide < 1.7 || wide > 2.8)) bad("a bed is about 2 m long");
    else if (is(a.o, /sofa|couch/i, /side|table|seat|part/i) && (wide < 1.2 || wide > 5)) bad("a sofa is 1.5-3 m wide");
    else if (is(a.o, /chair/i, /table|set/i) && (h < 0.6 || h > 1.6)) bad("a chair is 0.8-1.1 m high");
    if (is(a.o, ON_FLOOR, /cushion|side/i)) {
      const under = support(where, a);
      if (under && SURFACE.test(under.o.name) && a.box.min[1] > 0.4) add("on", [a.o.id], `${id(a)} stands on top of ${id(under)}. It belongs on the floor, next to it.`);
    }
    for (const b of furniture) {
      if (volume(a.box) > volume(b.box) || (volume(a.box) === volume(b.box) && a.o.id >= b.o.id)) continue;
      if (a.o.parent === b.o.id || (a.o.parent && a.o.parent === b.o.parent)) continue;
      const tucked = /chair|stool|bench/i.test(a.o.name) && /table|desk|counter|island/i.test(b.o.name);
      if (/shel(f|ves)|bookcase/i.test(b.o.name) && volume(a.box) < volume(b.box) * 0.15) continue;
      // parts of one thing: "washbasin" and "washbasin counter"
      if (a.o.name.replace(/[\d ]+$/, "").length > 3 && (b.o.name.startsWith(a.o.name.replace(/[\d ]+$/, "")) || a.o.name.startsWith(b.o.name.replace(/[\d ]+$/, ""))) && a.o.components.mesh!.asset !== b.o.components.mesh!.asset) continue;
      if (share(a, b) > (tucked ? 0.75 : 0.25)) add("overlap", [a.o.id, b.o.id], `${id(a)} at ${at(a.t.position)} and ${id(b)} at ${at(b.t.position)} are inside each other. Move one of them to free floor.`);
    }
    for (const w2 of all) if (isWall(w2) && share(a, w2) >= 0.12) add("wall", [a.o.id, w2.o.id], `${id(a)} at ${at(a.t.position)} sticks through ${id(w2)}. Move it into the room.`);
  }

  for (const a of all) {
    const { o, box } = a;
    if (HUNG.test(o.name) || OUTDOOR.test(o.name) || o.components.particles || o.components.body || o.components.behaviours?.some((b) => ["hover", "patrol", "spin", "collect", "chase", "goal", "door"].includes(b.type))) continue;
    if (!(isFurniture(o) || o.components.mesh!.asset) || box.min[1] < 0.12) continue;
    const under = support(where, a);
    const gap = box.min[1] - (under?.box.max[1] ?? 0);
    const leans = all.some((w) => w.o.id !== o.id && solid(w.o) && w.box.min[1] < box.min[1] && w.box.max[1] > box.min[1] + 0.1 && meet(box, w.box, 0.1));
    if (gap > 0.12 && !leans) add("float", [o.id], `${id(a)} floats ${r1(gap)} m above ${under ? id(under) : "the ground"}. Set its y to ${r1(under?.box.max[1] ?? 0)}.`);
  }

  for (const a of all) {
    const { mesh, material: m } = a.o.components;
    if (mesh!.shape === "model" || !m || surfaceOf(m.preset, a.o.name, m.color, mesh!.shape) !== "water" || !/pool|pond|lake/i.test(a.o.name)) continue;
    const top = a.box.max[1];
    const rims = all.filter((r) => r.o.id !== a.o.id && solid(r.o) && !WALL.test(r.o.name.replace(/pool wall/i, "")) && meet(a.box, r.box, 0.3) && !isFurniture(r.o) && !OUTDOOR.test(r.o.name));
    const rim = Math.max(0, ...rims.map((r) => r.box.max[1]));
    if (top <= 0.02) add("water", [a.o.id], `${id(a)} is under the ground, which can't be dug, so it isn't seen. Build a raised pool: a rim of four boxes 0.45 m high around it and the water's top at 0.38.`);
    else if (top > rim + 0.03) add("water", [a.o.id], `${id(a)} stands ${r1(top - rim)} m higher than what is around it, like a block. Build a rim around it (four boxes, not one box over the water) a little higher than the water, about 0.45 m.`);
    // a deck through the middle of the water
    const over = rims.find((r) => r.box.max[1] > top - 0.02 && holds(r, [middle(a.box)[0], r.box.max[1] - 0.01, middle(a.box)[2]]));
    if (over) add("covered", [a.o.id, over.o.id], `${id(over)} covers ${id(a)}. Make it a rim or deck around the water, from separate boxes.`);
  }

  faults.push(...access(scene, all));
  return faults;
}

/** What can't be reached on foot from where the player starts: a walk over a map of the floor, in 10 cm squares. */
function access(scene: Scene, all: Placed[]): Fault[] {
  const g = scene.game;
  if (g.player === "orbit" || !g.start) return [];
  const [sx, sy, sz] = g.start;
  const blocks = all.filter((a) => solid(a.o) && !opens(a.o) && !a.o.components.body && !a.o.components.behaviours?.some((b) => ["patrol", "collect", "goal", "teleport", "chase", "spin", "hover"].includes(b.type)) && a.box.max[1] > sy + 0.45 && a.box.min[1] < sy + 1.65);
  if (!blocks.length) return [];
  const reach = 70;
  const x0 = Math.max(sx - reach, Math.min(sx, ...blocks.map((a) => a.box.min[0])) - 1.5);
  const z0 = Math.max(sz - reach, Math.min(sz, ...blocks.map((a) => a.box.min[2])) - 1.5);
  const x1 = Math.min(sx + reach, Math.max(sx, ...blocks.map((a) => a.box.max[0])) + 1.5);
  const z1 = Math.min(sz + reach, Math.max(sz, ...blocks.map((a) => a.box.max[2])) + 1.5);
  const step = 0.1;
  const [nx, nz] = [Math.ceil((x1 - x0) / step), Math.ceil((z1 - z0) / step)];
  const full = new Uint8Array(nx * nz);
  const wide = 3;
  for (const a of blocks) {
    const from = [Math.floor((a.box.min[0] - x0) / step), Math.floor((a.box.min[2] - z0) / step)];
    const to = [Math.ceil((a.box.max[0] - x0) / step), Math.ceil((a.box.max[2] - z0) / step)];
    // thin walls fall between two squares: half squares are looked at too
    for (let i = Math.max(0, from[0]); i < Math.min(nx, to[0]); i++)
      for (let j = Math.max(0, from[1]); j < Math.min(nz, to[1]); j++) {
        const hit = [0.25, 0.75].some((u) => [0.25, 0.75].some((v) => [0.5, 1.05, 1.6].some((y) => holds(a, [x0 + (i + u) * step, sy + y, z0 + (j + v) * step]))));
        if (!hit) continue;
        for (let di = -wide; di <= wide; di++)
          for (let dj = -wide; dj <= wide; dj++) {
            if (di * di + dj * dj > 8 || i + di < 0 || j + dj < 0 || i + di >= nx || j + dj >= nz) continue;
            full[(i + di) * nz + j + dj] = 1;
          }
      }
  }
  // 1: blocked, 2: seen
  const flood = (start: number) => {
    const cells = [start];
    full[start] = 2;
    let edge = false;
    for (let k = 0; k < cells.length; k++) {
      const [i, j] = [Math.floor(cells[k] / nz), cells[k] % nz];
      if (!i || !j || i === nx - 1 || j === nz - 1) edge = true;
      for (const [a, b] of [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]]) {
        const n = a * nz + b;
        if (a < 0 || b < 0 || a >= nx || b >= nz || full[n]) continue;
        full[n] = 2;
        cells.push(n);
      }
    }
    return { cells, edge };
  };
  const first = Math.min(nx - 1, Math.floor((sx - x0) / step)) * nz + Math.min(nz - 1, Math.floor((sz - z0) / step));
  if (full[first] === 1) {
    const inside = blocks.filter((a) => meet(a.box, { min: [sx - 0.3, sy + 0.4, sz - 0.3], max: [sx + 0.3, sy + 1.7, sz + 0.3] }));
    return [{ key: "start", serious: true, ids: inside.map((a) => a.o.id), text: `The player starts at ${at(g.start)}, inside or against ${inside[0] ? `"${inside[0].o.name}"` : "something solid"}. Set "start" to free ground.` }];
  }
  flood(first);
  const out: Fault[] = [];
  for (let c = 0; c < full.length; c++) {
    if (full[c]) continue;
    const { cells, edge } = flood(c);
    if (edge || cells.length < 100) continue;
    const mark = new Set(cells);
    const near = all.filter((a) => {
      if (!isFurniture(a.o)) return false;
      const i0 = Math.floor((a.box.min[0] - x0) / step) - 4;
      const i1 = Math.floor((a.box.max[0] - x0) / step) + 4;
      const j0 = Math.floor((a.box.min[2] - z0) / step) - 4;
      const j1 = Math.floor((a.box.max[2] - z0) / step) + 4;
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) if ((i === i0 || i === i1 || j === j0 || j === j1) && mark.has(i * nz + j)) return true;
      return false;
    });
    if (!near.length) continue;
    const [is_, js] = [cells.map((n) => Math.floor(n / nz)), cells.map((n) => n % nz)];
    const [lo, hi] = [(v: number[]) => v.reduce((a, b) => Math.min(a, b), Infinity), (v: number[]) => v.reduce((a, b) => Math.max(a, b), -Infinity)];
    const area = `x ${r1(x0 + lo(is_) * step)} to ${r1(x0 + hi(is_) * step)}, z ${r1(z0 + lo(js) * step)} to ${r1(z0 + hi(js) * step)}`;
    out.push({ key: `access:${near.map((a) => a.o.id).sort()[0]}`, serious: true, ids: near.map((a) => a.o.id), text: `The area ${area} (with ${near.slice(0, 5).map((a) => `"${a.o.name}"`).join(", ")}) can't be reached on foot from the start. Cut a doorway of at least 1.2 x 2.2 m into the wall that closes it off, or move what stands in the way.` });
  }
  return out;
}

/** The ids of objects that are new or different. */
export function changedIds(before: Scene, after: Scene): Set<string> {
  const was = new Map(before.objects.map((o) => [o.id, JSON.stringify(o)]));
  return new Set(after.objects.filter((o) => was.get(o.id) !== JSON.stringify(o)).map((o) => o.id));
}
