import { LIMITS, freshId, topmost, type Csg, type CsgOp, type CsgPart, type Scene, type SceneObject, type Solid, type Vec3, SOLIDS } from "./scene-types";

/**
 * 3D Studio · where objects are in the world, and the edits that depend on it (grouping, moving into another parent,
 * joining and cutting shapes). Shared by the editor and the agent, so both do exactly the same thing. No three.js here:
 * the server uses it too.
 */

export type Quat = [number, number, number, number];
export interface Transform {
  position: Vec3;
  rotation: Quat;
  scale: Vec3;
}

const RAD = Math.PI / 180;
const round = (v: number) => Math.round(v * 1000) / 1000 || 0;
const round3 = (v: Vec3): Vec3 => [round(v[0]), round(v[1]), round(v[2])];

/** degrees around x, y, z → quaternion (three.js' "XYZ" order) */
export function quatOf(r: Vec3): Quat {
  const [cx, cy, cz] = r.map((d) => Math.cos((d * RAD) / 2));
  const [sx, sy, sz] = r.map((d) => Math.sin((d * RAD) / 2));
  return [sx * cy * cz + cx * sy * sz, cx * sy * cz - sx * cy * sz, cx * cy * sz + sx * sy * cz, cx * cy * cz - sx * sy * sz];
}

/** quaternion → degrees around x, y, z */
export function degreesOf([x, y, z, w]: Quat): Vec3 {
  const m13 = 2 * (x * z + w * y);
  const ry = Math.asin(Math.min(1, Math.max(-1, m13)));
  let rx: number;
  let rz = 0;
  if (Math.abs(m13) < 0.9999999) {
    rx = Math.atan2(-2 * (y * z - w * x), 1 - 2 * (x * x + y * y));
    rz = Math.atan2(-2 * (x * y - w * z), 1 - 2 * (y * y + z * z));
  } else rx = Math.atan2(2 * (y * z + w * x), 1 - 2 * (x * x + z * z));
  return [rx, ry, rz].map((v) => round((((v / RAD) % 360) + 360) % 360)) as Vec3;
}

export const mulQuat = ([ax, ay, az, aw]: Quat, [bx, by, bz, bw]: Quat): Quat => [
  ax * bw + aw * bx + ay * bz - az * by,
  ay * bw + aw * by + az * bx - ax * bz,
  az * bw + aw * bz + ax * by - ay * bx,
  aw * bw - ax * bx - ay * by - az * bz,
];
export const inverse = ([x, y, z, w]: Quat): Quat => [-x, -y, -z, w];

export function rotate([x, y, z]: Vec3, [qx, qy, qz, qw]: Quat): Vec3 {
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + qy * tz - qz * ty, y + qw * ty + qz * tx - qx * tz, z + qw * tz + qx * ty - qy * tx];
}

const IDENTITY: Transform = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const localOf = (o: SceneObject): Transform => ({ position: o.position, rotation: quatOf(o.rotation), scale: o.scale });

export function inWorld(parent: Transform, t: Transform): Transform {
  const p = rotate(t.position.map((v, i) => v * parent.scale[i]) as Vec3, parent.rotation);
  return {
    position: p.map((v, i) => v + parent.position[i]) as Vec3,
    rotation: mulQuat(parent.rotation, t.rotation),
    scale: t.scale.map((v, i) => v * parent.scale[i]) as Vec3,
  };
}

/** A world transform as seen from `parent`. */
export function fromWorld(parent: Transform, t: Transform): Transform {
  const inv = inverse(parent.rotation);
  const p = rotate(t.position.map((v, i) => v - parent.position[i]) as Vec3, inv);
  return {
    position: p.map((v, i) => v / parent.scale[i]) as Vec3,
    rotation: mulQuat(inv, t.rotation),
    scale: t.scale.map((v, i) => v / parent.scale[i]) as Vec3,
  };
}

/** Where every object is in the world. */
export function worldTransforms(objects: readonly SceneObject[]): Map<string, Transform> {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const out = new Map<string, Transform>();
  const at = (id: string, depth: number): Transform => {
    const known = out.get(id);
    if (known) return known;
    const o = byId.get(id);
    if (!o || depth > LIMITS.depth + 1) return IDENTITY;
    const t = o.parent ? inWorld(at(o.parent, depth + 1), localOf(o)) : localOf(o);
    out.set(id, t);
    return t;
  };
  for (const o of objects) at(o.id, 0);
  return out;
}

export interface Box {
  min: Vec3;
  max: Vec3;
}

/** The upright box around a [w, h, d] box standing on `t`. */
export function boxAround(size: Vec3, t: Transform): Box {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const x of [-0.5, 0.5])
    for (const y of [0, 1])
      for (const z of [-0.5, 0.5]) {
        const c = rotate([x * size[0] * t.scale[0], y * size[1] * t.scale[1], z * size[2] * t.scale[2]], t.rotation);
        for (let i = 0; i < 3; i++) {
          min[i] = Math.min(min[i], c[i] + t.position[i]);
          max[i] = Math.max(max[i], c[i] + t.position[i]);
        }
      }
  return { min, max };
}

export const joinBoxes = (boxes: Box[]): Box | null =>
  boxes.length
    ? {
        min: [0, 1, 2].map((i) => Math.min(...boxes.map((b) => b.min[i]))) as Vec3,
        max: [0, 1, 2].map((i) => Math.max(...boxes.map((b) => b.max[i]))) as Vec3,
      }
    : null;

/** The box around everything that can be seen (or around `ids` and what is in them); null when there's nothing. */
export function sceneBox(objects: readonly SceneObject[], ids?: Set<string>): Box | null {
  const world = worldTransforms(objects);
  const boxes = objects.filter((o) => o.components.mesh && (!ids || ids.has(o.id))).map((o) => boxAround(o.components.mesh!.size, world.get(o.id)!));
  return joinBoxes(boxes);
}

const placed = (o: SceneObject, parent: string | null, t: Transform): SceneObject => ({
  ...o,
  parent,
  position: round3(t.position),
  rotation: degreesOf(t.rotation),
  scale: round3(t.scale).map((v) => Math.min(LIMITS.scale, Math.max(0.001, v))) as Vec3,
});

/** Move an object into another parent (null: the scene) without it moving in the world. */
export function reparent(objects: readonly SceneObject[], id: string, parent: string | null): SceneObject[] {
  const world = worldTransforms(objects);
  const to = parent ? world.get(parent)! : IDENTITY;
  return objects.map((o) => (o.id === id ? placed(o, parent, fromWorld(to, world.get(id)!)) : o));
}

export const blankObject = (id: string, name: string): SceneObject => ({
  id,
  name,
  parent: null,
  visible: true,
  locked: false,
  position: [0, 0, 0],
  rotation: [0, 0, 0],
  scale: [1, 1, 1],
  components: {},
});

/** Put objects in a new group, standing under their middle. Null when there's nothing to group. */
export function groupObjects(scene: Scene, ids: string[], name = "Group"): { scene: Scene; id: string } | null {
  const top = topmost(scene.objects, ids);
  if (!top.length || scene.objects.length >= LIMITS.objects) return null;
  const world = worldTransforms(scene.objects);
  const chosen = new Set(top);
  const parents = new Set(scene.objects.filter((o) => chosen.has(o.id)).map((o) => o.parent));
  const parent = parents.size === 1 ? [...parents][0] : null;
  const at = top.map((id) => world.get(id)!.position);
  const mid = (i: number) => (Math.min(...at.map((p) => p[i])) + Math.max(...at.map((p) => p[i]))) / 2;
  const id = freshId(new Set(scene.objects.map((o) => o.id)), name);
  const centre: Transform = { position: [mid(0), Math.min(...at.map((p) => p[1])), mid(2)], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  const group = placed(blankObject(id, name), parent, fromWorld(parent ? world.get(parent)! : IDENTITY, centre));
  let objects = [...scene.objects, group];
  for (const child of top) objects = reparent(objects, child, id);
  return { scene: { ...scene, objects }, id };
}

/** Take a group apart: what was in it stays where it is. */
export function ungroup(scene: Scene, id: string): Scene {
  const group = scene.objects.find((o) => o.id === id);
  if (!group) return scene;
  let objects: SceneObject[] = scene.objects;
  for (const o of scene.objects) if (o.parent === id) objects = reparent(objects, o.id, group.parent);
  return { ...scene, objects: objects.filter((o) => o.id !== id) };
}

const csgParts = (c: Csg): number => c.parts.reduce((n, p) => n + 1 + (p.csg ? csgParts(p.csg) : 0), 0);
const csgDepth = (c: Csg): number => 1 + Math.max(0, ...c.parts.map((p) => (p.csg ? csgDepth(p.csg) : 0)));
export const isSolid = (o: SceneObject) => {
  const shape = o.components.mesh?.shape;
  return shape === "csg" || (SOLIDS as readonly string[]).includes(shape ?? "");
};

/**
 * Turn solids into one: joined, cut (the first minus the others) or where they overlap. The result takes the place, look
 * and name of the first. A string says why it can't be done.
 */
export function combine(scene: Scene, ids: string[], op: CsgOp): { scene: Scene; id: string } | string {
  const picked = [...new Set(ids)].map((id) => scene.objects.find((o) => o.id === id));
  if (picked.some((o) => !o)) return "one of the objects doesn't exist";
  const parts = picked as SceneObject[];
  if (parts.length < 2) return "pick at least two shapes";
  if (!parts.every(isSolid)) return "only solid shapes can be combined (not models, planes or trees)";
  if (scene.objects.some((o) => o.parent && ids.includes(o.parent))) return "a shape that has other objects in it can't be combined";
  const world = worldTransforms(scene.objects);
  const boxes = parts.map((o) => boxAround(o.components.mesh!.size, world.get(o.id)!));
  const box: Box =
    op === "join"
      ? joinBoxes(boxes)!
      : op === "cut"
        ? boxes[0]
        : { min: [0, 1, 2].map((i) => Math.max(...boxes.map((b) => b.min[i]))) as Vec3, max: [0, 1, 2].map((i) => Math.min(...boxes.map((b) => b.max[i]))) as Vec3 };
  const size = box.max.map((v, i) => round(v - box.min[i])) as Vec3;
  if (size.some((v) => v < 0.01)) return "the shapes don't overlap";
  const base: Vec3 = [(box.min[0] + box.max[0]) / 2, box.min[1], (box.min[2] + box.max[2]) / 2];
  const csg: Csg = {
    op,
    parts: parts.map((o): CsgPart => {
      const t = world.get(o.id)!;
      const m = o.components.mesh!;
      return {
        shape: m.shape as Solid | "csg",
        size: m.size.map((v, i) => round(v * t.scale[i])) as Vec3,
        position: round3(t.position.map((v, i) => v - base[i]) as Vec3),
        rotation: degreesOf(t.rotation),
        ...(m.csg ? { csg: m.csg, csgSize: m.csgSize } : {}),
      };
    }),
  };
  if (csgParts(csg) > LIMITS.csgParts || csgDepth(csg) > LIMITS.csgDepth) return "the combined shape has too many pieces";
  const first = parts[0];
  const parent = first.parent ? world.get(first.parent)! : IDENTITY;
  const made = placed({ ...first, components: { ...first.components, mesh: { shape: "csg", size, csg, csgSize: size } } }, first.parent, fromWorld(parent, { position: base, rotation: [0, 0, 0, 1], scale: [1, 1, 1] }));
  const gone = new Set(parts.slice(1).map((o) => o.id));
  return { scene: { ...scene, objects: scene.objects.filter((o) => !gone.has(o.id)).map((o) => (o.id === first.id ? made : o)) }, id: first.id };
}
