import { z } from "zod";
import {
  BEHAVIOUR_TYPES,
  CSG_OPS,
  DEFAULT_BODY,
  DEFAULT_EFFECTS,
  DEFAULT_GAME,
  DEFAULT_LIGHT,
  DEFAULT_MATERIAL,
  DEFAULT_SIZE,
  JOINTS,
  LIGHTS,
  LIMITS,
  MATERIALS,
  OBJECT_KINDS,
  PARTICLES,
  PLAYERS,
  QUALITIES,
  SHAPES,
  SKIES,
  SOLIDS,
  descendants,
  freshId,
  kindOf,
  newBehaviour,
  paramsOf,
  type Behaviour,
  type BehaviourType,
  type Csg,
  type GameSettings,
  type LightComponent,
  type MaterialComponent,
  type MeshComponent,
  type ObjectKind,
  type Scene,
  type SceneEnvironment,
  type SceneObject,
  type Shape,
  type Vec3,
} from "./scene-types";
import { blankObject, combine, groupObjects } from "./scene-math";

/**
 * 3D Studio · everything that changes a stored scene passes through here:
 *  - `applyOps`: the changes the agent makes. Every operation is checked and clamped before it touches the scene: a
 *    model's mistake skips that one operation (with a reason the chat can show), never corrupts the design. The agent
 *    writes simple flat fields ("kind", "color" …), which are turned into components here.
 *  - `parseScene`: a whole scene saved by the editor, checked and clamped the same way.
 *  - `sceneFrom`: a stored scene, upgraded to the current format when it is read.
 */

const num = z.coerce.number().refine(Number.isFinite);
const vec3 = z.array(num).length(3);
const hex = z.string().regex(/^#?[0-9a-f]{6}$/i).transform((s) => (s.startsWith("#") ? s : `#${s}`).toLowerCase());

const objectFields = z
  .object({
    id: z.string(),
    name: z.string(),
    kind: z.enum(OBJECT_KINDS),
    asset: z.string(),
    parent: z.string().nullable(),
    position: vec3,
    rotation: vec3,
    size: vec3,
    color: hex,
    material: z.enum(MATERIALS),
    opacity: num,
    solid: z.boolean(),
    light: z.enum(LIGHTS),
    intensity: num,
    distance: num,
    angle: num,
    /** how it moves in Play: "fixed" takes a body away */
    body: z.enum(["fixed", "dynamic", "kinematic"]),
    mass: num,
    behaviours: z.array(z.looseObject({ type: z.string() })).max(LIMITS.behaviours),
    script: z.string().max(LIMITS.script),
    particles: z.enum(PARTICLES),
  })
  .partial();
export type ObjectFields = z.infer<typeof objectFields>;

const environmentFields = z
  .object({ sky: z.enum(SKIES), groundColor: hex, groundSize: num, fog: z.boolean() })
  .partial();

const gameFields = z
  .object({
    player: z.enum(PLAYERS),
    start: vec3.nullable(),
    heading: num,
    speed: num,
    jump: num,
    gravity: num,
    lives: num,
    targetScore: num,
    timeLimit: num,
    intro: z.string(),
  })
  .partial();

export const sceneOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), object: objectFields }),
  z.object({ op: z.literal("update"), id: z.string(), object: objectFields }),
  z.object({ op: z.literal("remove"), id: z.string() }),
  /** copies of an object (with everything in it), each `offset` further than the last (rows, grids of rows, stairs) */
  z.object({ op: z.literal("repeat"), id: z.string(), count: z.coerce.number().int(), offset: vec3 }),
  z.object({ op: z.literal("group"), ids: z.array(z.string()).min(1), name: z.string().optional() }),
  /** solids into one shape; "cut" takes the others away from the first */
  z.object({ op: z.literal("combine"), ids: z.array(z.string()).min(2), how: z.enum(CSG_OPS) }),
  z.object({ op: z.literal("game"), game: gameFields }),
  z.object({ op: z.literal("clear") }),
  z.object({ op: z.literal("environment"), environment: environmentFields }),
]);
export type SceneOp = z.infer<typeof sceneOpSchema>;

/** Natural sizes of models (metres), to scale one to the size asked for. */
export type AssetSizes = (id: string) => Vec3 | null;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number) => Math.round(v * 1000) / 1000;
const pos = (v: Vec3): Vec3 => v.map((c) => round(clamp(c, -LIMITS.coord, LIMITS.coord))) as Vec3;
const rot = (v: Vec3): Vec3 => v.map((c) => round(((c % 360) + 360) % 360)) as Vec3;
const dims = (v: Vec3): Vec3 => v.map((c) => round(clamp(Math.abs(c), 0.01, LIMITS.size))) as Vec3;
/** a plane always lies flat (a floor, a lot, a pond): only its width and depth count */
const shaped = (shape: MeshComponent["shape"], v: Vec3): Vec3 => (shape === "plane" ? [v[0], 0.02, v[2]] : v);
const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
const cleanName = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, LIMITS.name);

const isShape = (k: string): k is Shape => (SHAPES as readonly string[]).includes(k);

/** A model's box: the natural size scaled (same proportions) to fit inside `asked`. */
function assetBox(natural: Vec3, asked?: Vec3): Vec3 {
  if (!asked) return natural;
  const s = Math.min(...asked.map((a, i) => Math.abs(a) / natural[i]).filter((v) => Number.isFinite(v) && v > 0));
  return Number.isFinite(s) ? (natural.map((n) => n * s) as Vec3) : natural;
}

const cleanLight = (l: LightComponent): LightComponent => ({
  type: l.type,
  color: l.color,
  intensity: round(clamp(l.intensity, 0, 100)),
  distance: round(clamp(l.distance, 0, LIMITS.size)),
  angle: round(clamp(l.angle, 1, 85)),
  castShadow: l.castShadow,
});

/** The agent's flat fields on top of an object (a new one, or one that exists), or why that can't be. */
function withFields(scene: Scene, base: SceneObject, f: ObjectFields, assetSize: AssetSizes, isNew: boolean): SceneObject | string {
  const was = isNew ? null : kindOf(base);
  const kind = f.kind ?? (f.asset ? "asset" : (was ?? (f.light ? "light" : "box")));
  const changed = kind !== was;
  const c = { ...base.components };

  if (kind === "asset") {
    const asset = f.asset ?? c.mesh?.asset;
    if (!asset) return "an asset needs an asset id";
    const natural = assetSize(asset);
    if (!natural) return `there is no asset "${asset}" in the library`;
    // a new model or a new size: fit the model's own proportions into the box
    const refit = changed || !!f.size || asset !== c.mesh?.asset;
    const box = refit ? assetBox(natural, (f.size as Vec3 | undefined) ?? c.mesh?.size) : c.mesh!.size;
    c.mesh = { shape: "model", asset, size: dims(box) };
  } else if (isShape(kind)) {
    const size = (f.size as Vec3 | undefined) ?? (c.mesh && c.mesh.shape !== "model" ? c.mesh.size : DEFAULT_SIZE[kind]);
    c.mesh = { shape: kind, size: shaped(kind, dims(size)) };
  } else if (kind === "csg") {
    if (f.size) c.mesh = { ...c.mesh!, size: dims(f.size as Vec3) };
  } else delete c.mesh;

  if (c.mesh) {
    const m: MaterialComponent = { ...(c.material ?? DEFAULT_MATERIAL) };
    if (f.color) m.color = f.color;
    if (f.material) m.preset = f.material;
    if (f.opacity != null) m.opacity = round(clamp(f.opacity, 0, 1));
    c.material = m;
    if (f.solid === false) delete c.collider;
    else if (f.solid || isNew || (changed && (was === "light" || was === "group"))) c.collider = {};
  } else {
    delete c.material;
    delete c.collider;
  }
  if (kind === "light" || (f.light && c.mesh) || (c.light && !changed)) {
    const l = c.light ?? DEFAULT_LIGHT;
    c.light = cleanLight({
      ...l,
      type: f.light ?? l.type,
      // a lamp that is a mesh and a light keeps the two colours apart: `color` is the mesh's
      color: (c.mesh ? undefined : f.color) ?? l.color,
      intensity: f.intensity ?? l.intensity,
      distance: f.distance ?? l.distance,
      angle: f.angle ?? l.angle,
    });
  } else if (changed) delete c.light;

  if (f.body === "fixed") delete c.body;
  else if (f.body || (f.mass != null && c.body)) {
    if (!c.mesh) return "only an object with a shape can have a body";
    c.body = { ...(c.body ?? DEFAULT_BODY), ...(f.body ? { type: f.body } : {}), ...(f.mass != null ? { mass: round(clamp(f.mass, 0.01, 100000)) } : {}) };
  }
  if (!c.mesh) delete c.body;
  if (f.behaviours) {
    const list = f.behaviours.flatMap((b) => cleanBehaviour(b) ?? []);
    if (list.length < f.behaviours.length) return `unknown behaviour (there are: ${BEHAVIOUR_TYPES.join(", ")})`;
    if (list.length) c.behaviours = list;
    else delete c.behaviours;
  }
  if (f.script != null) {
    if (f.script.trim()) c.script = { code: f.script, enabled: true };
    else delete c.script;
  }
  if (f.particles) c.particles = { preset: f.particles, color: f.color ?? c.particles?.color ?? "#ffffff", amount: 1, size: 1 };

  let parent = base.parent;
  if (f.parent !== undefined) {
    parent = f.parent || null;
    if (parent && !scene.objects.some((o) => o.id === parent)) return `there is no object "${parent}" to put it in`;
    if (parent && (parent === base.id || descendants(scene.objects, base.id).has(parent))) return "an object can't be inside itself";
    if (parent && depthOf(scene.objects, parent) >= LIMITS.depth) return "it would be nested too deeply";
  }
  return {
    ...base,
    name: (f.name != null && cleanName(f.name)) || base.name || f.asset || kind,
    parent,
    position: f.position ? pos(f.position as Vec3) : base.position,
    rotation: f.rotation ? rot(f.rotation as Vec3) : base.rotation,
    components: c,
  };
}

/**
 * A behaviour with every setting it needs, in range; null for a type that doesn't exist. Settings come either in
 * `params` (the editor) or next to `type` (the agent).
 */
export function cleanBehaviour(raw: { type: string; [k: string]: unknown }): Behaviour | null {
  if (!(BEHAVIOUR_TYPES as string[]).includes(raw.type)) return null;
  const b = newBehaviour(raw.type as BehaviourType);
  const given = { ...raw, ...(raw.params && typeof raw.params === "object" ? (raw.params as Record<string, unknown>) : {}) } as Record<string, unknown>;
  for (const [key, p] of Object.entries(paramsOf(b.type))) {
    const v = given[key];
    if (v == null) continue;
    if (p.kind === "number" && Number.isFinite(Number(v))) b.params[key] = round(clamp(Number(v), p.min, p.max));
    else if (p.kind === "choice" && p.options.includes(String(v))) b.params[key] = String(v);
    else if (p.kind === "text" && typeof v === "string") b.params[key] = v.slice(0, LIMITS.text);
    else if (p.kind === "vec3" && vec3.safeParse(v).success) b.params[key] = pos(vec3.parse(v) as Vec3);
  }
  return b;
}

const cleanGame = (g: GameSettings): GameSettings => ({
  player: g.player,
  start: g.start && pos(g.start),
  heading: rot([0, g.heading, 0])[1],
  speed: round(clamp(g.speed, 0.5, 50)),
  jump: round(clamp(g.jump, 0, 50)),
  gravity: round(clamp(g.gravity, 0, 50)),
  lives: Math.round(clamp(g.lives, 1, 99)),
  targetScore: Math.round(clamp(g.targetScore, 0, 1e6)),
  timeLimit: Math.round(clamp(g.timeLimit, 0, 7200)),
  intro: g.intro.slice(0, LIMITS.text),
});

/** how many levels down an object is (1 = directly in the scene) */
function depthOf(objects: readonly SceneObject[], id: string): number {
  const byId = new Map(objects.map((o) => [o.id, o]));
  let n = 0;
  for (let at = byId.get(id); at && n <= LIMITS.depth + 1; at = at.parent ? byId.get(at.parent) : undefined) n++;
  return n;
}

/** Copies of `id` and everything in it, with new ids (the first is the copy of `id` itself). */
export function copyTree(objects: readonly SceneObject[], id: string, taken: Set<string>): SceneObject[] {
  const inside = descendants(objects, id);
  const src = [objects.find((o) => o.id === id)!, ...objects.filter((o) => inside.has(o.id))];
  const ids = new Map<string, string>();
  for (const o of src) {
    const next = freshId(taken, o.name);
    taken.add(next);
    ids.set(o.id, next);
  }
  return src.map((o) => ({ ...structuredClone(o), id: ids.get(o.id)!, parent: o.id === id ? o.parent : ids.get(o.parent!)! }));
}

const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
/** The id `ref` means: itself, or that of the only object with this name (when several have it, none is guessed). */
function refTo(s: Scene, ref: string): string {
  if (s.objects.some((o) => o.id === ref)) return ref;
  const want = slug(ref);
  const named = want ? s.objects.filter((o) => slug(o.name) === want) : [];
  return named.length === 1 ? named[0].id : ref;
}

/**
 * Apply operations in order to a copy of `scene`. Returns the new scene, how many operations were applied, and a
 * reason for each one skipped.
 */
export function applyOps(scene: Scene, rawOps: unknown[], assetSize: AssetSizes): { scene: Scene; applied: number; skipped: string[] } {
  const s: Scene = structuredClone(scene);
  let applied = 0;
  const skipped: string[] = [];
  const full = (more = 1) => s.objects.length + more > LIMITS.objects;
  rawOps.forEach((raw, i) => {
    const parsed = sceneOpSchema.safeParse(raw);
    const label = `#${i + 1}${raw && typeof raw === "object" && "op" in raw ? ` (${String((raw as { op: unknown }).op)})` : ""}`;
    if (!parsed.success) return skipped.push(`${label}: not a valid change`);
    const op = parsed.data;
    // the model often calls an object it gave no id by its name
    if ("id" in op) op.id = refTo(s, op.id);
    if ("ids" in op) op.ids = op.ids.map((id) => refTo(s, id));
    const find = (id: string) => s.objects.findIndex((o) => o.id === id);
    switch (op.op) {
      case "add": {
        if (full()) return skipped.push(`${label}: the scene is full (${LIMITS.objects} objects)`);
        const f = op.object;
        const taken = new Set(s.objects.map((o) => o.id));
        const id = f.id && ID.test(f.id) && !taken.has(f.id) ? f.id : freshId(taken, f.name || f.asset || f.kind || "box");
        const o = withFields(s, blankObject(id, ""), f, assetSize, true);
        if (typeof o === "string") return skipped.push(`${label}: ${o}`);
        s.objects.push(o);
        break;
      }
      case "update": {
        const at = find(op.id);
        if (at < 0) return skipped.push(`${label}: no object "${op.id}"`);
        const o = withFields(s, s.objects[at], op.object, assetSize, false);
        if (typeof o === "string") return skipped.push(`${label}: ${o}`);
        s.objects[at] = o;
        break;
      }
      case "remove": {
        if (find(op.id) < 0) return skipped.push(`${label}: no object "${op.id}"`);
        const gone = descendants(s.objects, op.id).add(op.id);
        s.objects = s.objects.filter((o) => !gone.has(o.id));
        break;
      }
      case "repeat": {
        const at = find(op.id);
        if (at < 0) return skipped.push(`${label}: no object "${op.id}"`);
        const count = clamp(op.count, 1, 100);
        const src = s.objects[at];
        const originals = [...s.objects];
        const taken = new Set(originals.map((o) => o.id));
        const each = descendants(originals, op.id).size + 1;
        let made = 0;
        for (let k = 1; k <= count && !full(each); k++, made++) {
          const [root, ...rest] = copyTree(originals, op.id, taken);
          root.position = pos(src.position.map((c, j) => c + (op.offset[j] ?? 0) * k) as Vec3);
          s.objects.push(root, ...rest);
        }
        if (!made) return skipped.push(`${label}: the scene is full (${LIMITS.objects} objects)`);
        break;
      }
      case "group": {
        const gone = op.ids.find((id) => find(id) < 0);
        if (gone) return skipped.push(`${label}: no object "${gone}"`);
        const made = groupObjects(s, op.ids, (op.name && cleanName(op.name)) || "Group");
        if (!made) return skipped.push(`${label}: the scene is full (${LIMITS.objects} objects)`);
        if (made.scene.objects.some((o) => depthOf(made.scene.objects, o.id) > LIMITS.depth)) return skipped.push(`${label}: it would be nested too deeply`);
        s.objects = made.scene.objects;
        break;
      }
      case "combine": {
        const made = combine(s, op.ids, op.how);
        if (typeof made === "string") return skipped.push(`${label}: ${made}`);
        s.objects = made.scene.objects;
        break;
      }
      case "game":
        s.game = cleanGame({ ...s.game, ...(op.game as Partial<GameSettings>) });
        break;
      case "clear":
        s.objects = [];
        break;
      case "environment":
        s.environment = withEnvironment(s.environment, op.environment);
        break;
    }
    applied++;
  });
  return { scene: s, applied, skipped };
}

function withEnvironment(was: SceneEnvironment, e: z.infer<typeof environmentFields>): SceneEnvironment {
  const env = { ...was };
  if (e.sky) env.sky = e.sky;
  if (e.groundColor) env.groundColor = e.groundColor;
  if (e.groundSize != null) env.groundSize = round(clamp(e.groundSize, 10, LIMITS.groundSize));
  if (e.fog != null) env.fog = e.fog;
  return env;
}

// ───────────── a whole scene ─────────────

const finite = z.number().refine(Number.isFinite);
const v3 = z.tuple([finite, finite, finite]);
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const mediaId = z.string().regex(/^[\w-]{1,40}$/);

const csgSchema: z.ZodType<Csg> = z.lazy(() =>
  z.object({
    op: z.enum(CSG_OPS),
    parts: z
      .array(
        z.object({
          shape: z.enum([...SOLIDS, "csg"]),
          size: v3.transform(dims),
          position: v3.transform(pos),
          rotation: v3.transform(rot),
          csg: csgSchema.optional(),
          csgSize: v3.transform(dims).optional(),
        }),
      )
      .min(1)
      .max(LIMITS.csgParts),
  }),
);
/** whether a combined shape is complete and not too large or deep to compute */
function csgOk(c: Csg | undefined): boolean {
  let parts = 0;
  const walk = (x: Csg | undefined, depth: number): boolean =>
    !!x && depth <= LIMITS.csgDepth && x.parts.every((p) => ++parts <= LIMITS.csgParts && (p.shape !== "csg" || (!!p.csgSize && walk(p.csg, depth + 1))));
  return walk(c, 1);
}

const meshSchema = z
  .object({ shape: z.enum([...SHAPES, "model", "csg"]), size: v3, asset: z.string().max(120).optional(), csg: csgSchema.optional(), csgSize: v3.optional() })
  .refine((m) => (m.shape === "model" ? !!m.asset : m.shape === "csg" ? csgOk(m.csg) && !!m.csgSize : true))
  .transform((m): MeshComponent => ({
    shape: m.shape,
    size: shaped(m.shape, dims(m.size)),
    ...(m.shape === "model" ? { asset: m.asset } : {}),
    ...(m.shape === "csg" ? { csg: m.csg, csgSize: dims(m.csgSize!) } : {}),
  }));
const unit = finite.transform((v) => round(clamp(v, 0, 1)));
const tile = finite.transform((v) => round(clamp(v, 0.01, 1000)));

const between = (lo: number, hi: number) => finite.transform((v) => round(clamp(v, lo, hi)));
const scale3 = v3.transform((v) => v.map((c) => round(clamp(Math.abs(c), 0.001, LIMITS.scale))) as Vec3);
const flag = z.object({}).transform(() => ({}));

const objectSchema = z.object({
  id: z.string().regex(ID),
  name: z.string().transform((s) => cleanName(s) || "Object"),
  parent: z.string().nullable(),
  visible: z.boolean(),
  locked: z.boolean(),
  position: v3.transform(pos),
  rotation: v3.transform(rot),
  scale: scale3,
  components: z.object({
    mesh: meshSchema.optional(),
    material: z
      .object({
        preset: z.enum(MATERIALS),
        color,
        opacity: unit.optional(),
        roughness: unit.optional(),
        metalness: unit.optional(),
        map: z.object({ media: mediaId, type: z.enum(["image", "video"]), repeat: z.tuple([tile, tile]) }).optional(),
      })
      .optional(),
    light: z
      .object({ type: z.enum(LIGHTS), color, intensity: finite, distance: finite, angle: finite, castShadow: z.boolean() })
      .transform(cleanLight)
      .optional(),
    collider: flag.optional(),
    trigger: flag.optional(),
    body: z
      .object({ type: z.enum(["dynamic", "kinematic"]), mass: between(0.01, 100000), friction: between(0, 2), bounce: between(0, 1), upright: z.boolean() })
      .optional(),
    joint: z.object({ type: z.enum(JOINTS), to: z.string().nullable(), axis: z.enum(["x", "y", "z"]), anchor: v3.transform(pos) }).optional(),
    behaviours: z
      .array(z.object({ type: z.string(), params: z.record(z.string(), z.unknown()) }).transform((b, ctx) => cleanBehaviour(b) ?? (ctx.addIssue(`unknown behaviour "${b.type.slice(0, 40)}"`), z.NEVER)))
      .max(LIMITS.behaviours)
      .optional(),
    script: z.object({ code: z.string().max(LIMITS.script), enabled: z.boolean() }).optional(),
    animation: z
      .object({
        duration: between(0.1, 600),
        repeat: z.enum(["once", "loop", "pingpong"]),
        autoplay: z.boolean(),
        keys: z
          .array(z.object({ t: between(0, 600), position: v3.transform(pos).optional(), rotation: v3.optional(), scale: scale3.optional() }))
          .max(LIMITS.keys)
          .transform((k) => k.sort((a, b) => a.t - b.t)),
      })
      .optional(),
    particles: z.object({ preset: z.enum(PARTICLES), color, amount: between(0.1, 5), size: between(0.1, 10) }).optional(),
    audio: z.object({ media: mediaId, volume: unit, loop: z.boolean(), autoplay: z.boolean(), distance: between(0, LIMITS.size) }).optional(),
    camera: z.object({ fov: between(10, 120), order: between(0, 1000) }).optional(),
  }),
});

const sceneSchema = z.object({
  version: z.literal(2),
  environment: z.object({ sky: z.enum(SKIES), groundColor: color, groundSize: finite.transform((v) => round(clamp(v, 10, LIMITS.groundSize))), fog: z.boolean() }),
  game: z
    .object({
      player: z.enum(PLAYERS),
      start: v3.nullable(),
      heading: finite,
      speed: finite,
      jump: finite,
      gravity: finite,
      lives: finite,
      targetScore: finite,
      timeLimit: finite,
      intro: z.string(),
    })
    .transform(cleanGame),
  effects: z.object({ quality: z.enum(QUALITIES), bloom: between(0, 2), ao: z.boolean(), vignette: z.boolean(), look: z.literal(2).optional() }),
  objects: z.array(objectSchema).max(LIMITS.objects),
});

/** A scene saved by the editor, checked and clamped; or why it can't be saved. */
export function parseScene(value: unknown): { scene: Scene } | { error: string } {
  const parsed = sceneSchema.safeParse(value);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { error: `The scene isn't valid (${first.path.join(".") || "scene"}: ${first.message}).` };
  }
  const scene = parsed.data as Scene;
  const byId = new Map(scene.objects.map((o) => [o.id, o]));
  if (byId.size !== scene.objects.length) return { error: "The scene isn't valid (two objects have the same id)." };
  for (const o of scene.objects) {
    if (o.parent !== null && !byId.has(o.parent)) return { error: `The scene isn't valid (the object "${o.name}" belongs to one that doesn't exist).` };
    // also catches a loop: its depth never ends
    if (depthOf(scene.objects, o.id) > LIMITS.depth) return { error: `The object "${o.name}" is nested too deeply (at most ${LIMITS.depth} levels).` };
  }
  return { scene };
}

/** An object of format 1: everything flat, no tree. */
interface ObjectV1 {
  id: string;
  name: string;
  kind: Shape | "asset";
  asset?: string;
  position: Vec3;
  rotation: Vec3;
  size: Vec3;
  color: string;
  material: MaterialComponent["preset"];
  solid: boolean;
}

function fromV1(o: ObjectV1): SceneObject {
  return {
    id: o.id,
    name: o.name,
    parent: null,
    visible: true,
    locked: false,
    position: o.position,
    rotation: o.rotation,
    scale: [1, 1, 1],
    components: {
      mesh: { shape: o.kind === "asset" ? "model" : o.kind, size: o.size, ...(o.kind === "asset" ? { asset: o.asset } : {}) },
      material: { preset: o.material, color: o.color },
      ...(o.solid ? { collider: {} } : {}),
    },
  };
}

/** A stored scene, in the current format (format 1 is upgraded); `fallback` when it isn't a scene. */
export function sceneFrom(value: unknown, fallback: Scene): Scene {
  const v = value as { version?: number; objects?: unknown; environment?: SceneEnvironment; game?: Partial<GameSettings>; effects?: Partial<Scene["effects"]> } | null;
  if (!v || !Array.isArray(v.objects) || !v.environment) return structuredClone(fallback);
  const rest = { version: 2 as const, environment: v.environment, game: { ...DEFAULT_GAME, ...v.game }, effects: { ...DEFAULT_EFFECTS, ...v.effects, ...(v.effects?.look === 2 ? {} : { ao: true, look: 2 as const }) } };
  if (v.version === 1) return { ...rest, objects: (v.objects as ObjectV1[]).map(fromV1) };
  return v.version === 2 ? { ...rest, objects: v.objects as SceneObject[] } : structuredClone(fallback);
}

export type { ObjectKind };
