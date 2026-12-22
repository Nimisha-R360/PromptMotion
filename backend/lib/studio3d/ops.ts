import { z } from "zod";
import {
  LIMITS,
  MATERIALS,
  OBJECT_KINDS,
  SKIES,
  type MaterialKind,
  type ObjectKind,
  type Scene,
  type SceneEnvironment,
  type SceneObject,
  type Vec3,
} from "./scene-types";

/**
 * 3D Studio · the changes the agent (later also the user's own edits) make to a scene. Every operation is checked and
 * clamped here before it touches the scene: a model's mistake skips that one operation (with a reason the chat can
 * show), never corrupts the design.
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
    position: vec3,
    rotation: vec3,
    size: vec3,
    color: hex,
    material: z.enum(MATERIALS),
    solid: z.boolean(),
  })
  .partial();
export type ObjectFields = z.infer<typeof objectFields>;

const environmentFields = z
  .object({ sky: z.enum(SKIES), groundColor: hex, groundSize: num, fog: z.boolean() })
  .partial();

export const sceneOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), object: objectFields }),
  z.object({ op: z.literal("update"), id: z.string(), object: objectFields }),
  z.object({ op: z.literal("remove"), id: z.string() }),
  /** copies of an object, each `offset` further than the last (rows, grids of rows, stairs) */
  z.object({ op: z.literal("repeat"), id: z.string(), count: z.coerce.number().int(), offset: vec3 }),
  z.object({ op: z.literal("clear") }),
  z.object({ op: z.literal("environment"), environment: environmentFields }),
]);
export type SceneOp = z.infer<typeof sceneOpSchema>;

/** Natural sizes of library assets (metres), to scale an asset to the size asked for. */
export type AssetSizes = (id: string) => Vec3 | null;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number) => Math.round(v * 1000) / 1000;
const pos = (v: Vec3): Vec3 => v.map((c) => round(clamp(c, -LIMITS.coord, LIMITS.coord))) as Vec3;
const rot = (v: Vec3): Vec3 => v.map((c) => round(((c % 360) + 360) % 360)) as Vec3;
const dims = (v: Vec3): Vec3 => v.map((c) => round(clamp(Math.abs(c), 0.01, LIMITS.size))) as Vec3;
/** a plane always lies flat (a floor, a lot, a pond): only its width and depth count */
const shaped = (kind: ObjectKind, v: Vec3): Vec3 => (kind === "plane" ? [v[0], 0.02, v[2]] : v);
const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/i;

const DEFAULT_SIZE: Record<Exclude<ObjectKind, "asset">, Vec3> = {
  box: [1, 1, 1],
  sphere: [1, 1, 1],
  cylinder: [1, 1, 1],
  cone: [1, 1, 1],
  torus: [1, 0.3, 1],
  plane: [4, 0.02, 4],
  ramp: [1, 1, 2],
  tree: [4, 6, 4],
  pine: [3, 8, 3],
};

function newId(scene: Scene, base: string): string {
  const stem =
    base
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30) || "object";
  const taken = new Set(scene.objects.map((o) => o.id));
  for (let n = 1; ; n++) if (!taken.has(`${stem}-${n}`)) return `${stem}-${n}`;
}

/** An asset's box: the natural size scaled (same proportions) to fit inside `asked`. */
function assetBox(natural: Vec3, asked?: Vec3): Vec3 {
  if (!asked) return natural;
  const s = Math.min(...asked.map((a, i) => Math.abs(a) / natural[i]).filter((v) => Number.isFinite(v) && v > 0));
  return Number.isFinite(s) ? (natural.map((n) => n * s) as Vec3) : natural;
}

function build(scene: Scene, f: ObjectFields, assetSize: AssetSizes): SceneObject | string {
  const kind = f.kind ?? (f.asset ? "asset" : "box");
  let natural: Vec3 | null = null;
  if (kind === "asset") {
    if (!f.asset) return "an asset needs an asset id";
    natural = assetSize(f.asset);
    if (!natural) return `there is no asset "${f.asset}" in the library`;
  }
  const id = f.id && ID.test(f.id) && !scene.objects.some((o) => o.id === f.id) ? f.id : newId(scene, f.name || f.asset || kind);
  const size = kind === "asset" ? assetBox(natural!, f.size as Vec3 | undefined) : ((f.size as Vec3 | undefined) ?? DEFAULT_SIZE[kind]);
  return {
    id,
    name: (f.name ?? f.asset ?? kind).trim().slice(0, LIMITS.name) || kind,
    kind,
    ...(kind === "asset" ? { asset: f.asset } : {}),
    position: pos((f.position as Vec3 | undefined) ?? [0, 0, 0]),
    rotation: rot((f.rotation as Vec3 | undefined) ?? [0, 0, 0]),
    size: shaped(kind, dims(size)),
    color: f.color ?? "#c8c8c8",
    material: (f.material ?? "matte") as MaterialKind,
    solid: f.solid ?? true,
  };
}

function patch(o: SceneObject, f: ObjectFields, assetSize: AssetSizes): SceneObject | string {
  const kind = f.kind ?? o.kind;
  const asset = kind === "asset" ? (f.asset ?? o.asset) : undefined;
  let size = (f.size as Vec3 | undefined) ?? o.size;
  if (kind === "asset") {
    if (!asset) return "an asset needs an asset id";
    const natural = assetSize(asset);
    if (!natural) return `there is no asset "${asset}" in the library`;
    // a new asset or a new size: fit the asset's own proportions into the box
    if (f.size || f.asset || f.kind) size = assetBox(natural, size);
  } else if (f.kind && o.kind === "asset" && !f.size) size = DEFAULT_SIZE[kind as Exclude<ObjectKind, "asset">];
  const next: SceneObject = {
    ...o,
    name: f.name != null ? f.name.trim().slice(0, LIMITS.name) || o.name : o.name,
    kind,
    position: f.position ? pos(f.position as Vec3) : o.position,
    rotation: f.rotation ? rot(f.rotation as Vec3) : o.rotation,
    size: shaped(kind, dims(size)),
    color: f.color ?? o.color,
    material: (f.material ?? o.material) as MaterialKind,
    solid: f.solid ?? o.solid,
  };
  if (asset) next.asset = asset;
  else delete next.asset;
  return next;
}

/**
 * Apply operations in order to a copy of `scene`. Returns the new scene, how many operations were applied, and a
 * reason for each one skipped.
 */
export function applyOps(scene: Scene, rawOps: unknown[], assetSize: AssetSizes): { scene: Scene; applied: number; skipped: string[] } {
  const s: Scene = structuredClone(scene);
  let applied = 0;
  const skipped: string[] = [];
  const full = () => s.objects.length >= LIMITS.objects;
  rawOps.forEach((raw, i) => {
    const parsed = sceneOpSchema.safeParse(raw);
    const label = `#${i + 1}${raw && typeof raw === "object" && "op" in raw ? ` (${String((raw as { op: unknown }).op)})` : ""}`;
    if (!parsed.success) return skipped.push(`${label}: not a valid change`);
    const op = parsed.data;
    const find = (id: string) => s.objects.findIndex((o) => o.id === id);
    switch (op.op) {
      case "add": {
        if (full()) return skipped.push(`${label}: the scene is full (${LIMITS.objects} objects)`);
        const o = build(s, op.object, assetSize);
        if (typeof o === "string") return skipped.push(`${label}: ${o}`);
        s.objects.push(o);
        break;
      }
      case "update": {
        const at = find(op.id);
        if (at < 0) return skipped.push(`${label}: no object "${op.id}"`);
        const o = patch(s.objects[at], op.object, assetSize);
        if (typeof o === "string") return skipped.push(`${label}: ${o}`);
        s.objects[at] = o;
        break;
      }
      case "remove": {
        const at = find(op.id);
        if (at < 0) return skipped.push(`${label}: no object "${op.id}"`);
        s.objects.splice(at, 1);
        break;
      }
      case "repeat": {
        const at = find(op.id);
        if (at < 0) return skipped.push(`${label}: no object "${op.id}"`);
        const count = clamp(op.count, 1, 100);
        const src = s.objects[at];
        let made = 0;
        for (let k = 1; k <= count && !full(); k++, made++)
          s.objects.push({
            ...structuredClone(src),
            id: newId(s, src.name),
            position: pos(src.position.map((c, j) => c + (op.offset[j] ?? 0) * k) as Vec3),
          });
        if (!made) return skipped.push(`${label}: the scene is full (${LIMITS.objects} objects)`);
        break;
      }
      case "clear":
        s.objects = [];
        break;
      case "environment": {
        const e = op.environment;
        const env: SceneEnvironment = { ...s.environment };
        if (e.sky) env.sky = e.sky;
        if (e.groundColor) env.groundColor = e.groundColor;
        if (e.groundSize != null) env.groundSize = round(clamp(e.groundSize, 10, LIMITS.groundSize));
        if (e.fog != null) env.fog = e.fog;
        s.environment = env;
        break;
      }
    }
    applied++;
  });
  return { scene: s, applied, skipped };
}

/** A stored scene, checked (and repaired where it can be) when it's read back. */
export function sceneFrom(value: unknown, fallback: Scene): Scene {
  const v = value as Partial<Scene> | null;
  if (!v || v.version !== 1 || !Array.isArray(v.objects) || !v.environment) return structuredClone(fallback);
  return v as Scene;
}
