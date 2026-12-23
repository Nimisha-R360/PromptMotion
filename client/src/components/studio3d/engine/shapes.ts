import * as THREE from "three";
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Manifold, ManifoldToplevel } from "manifold-3d";
import type { Csg, Shape, Vec3 } from "@backend/lib/studio3d/scene-types";

/**
 * 3D Studio · the geometry of the built-in shapes and of combined ones. Every shape fills a 1 × 1 × 1 box standing on the
 * origin (y from 0 to 1), so an object's `size` is simply its scale.
 */

const onBase = (g: THREE.BufferGeometry) => g.translate(0, 0.5, 0);

/** a wedge rising along +z */
function ramp(): THREE.BufferGeometry {
  const a = [-0.5, 0, -0.5], b = [0.5, 0, -0.5], c = [0.5, 0, 0.5], d = [-0.5, 0, 0.5], e = [0.5, 1, 0.5], f = [-0.5, 1, 0.5];
  // counter-clockwise seen from outside, so normals face out
  const tris = [/* bottom */ a, b, c, a, c, d, /* back (+z) */ d, c, e, d, e, f, /* slope */ a, e, b, a, f, e, /* sides */ a, d, f, b, e, c];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(tris.flat(), 3));
  g.computeVertexNormals();
  return projectUv(g, [1, 1, 1]);
}

/** Texture coordinates from the side a face looks to, 0 to 1 across the box `size` standing on the origin. */
function projectUv(g: THREE.BufferGeometry, size: Vec3): THREE.BufferGeometry {
  const p = g.getAttribute("position");
  const n = g.getAttribute("normal");
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i) / size[0] + 0.5, y = p.getY(i) / size[1], z = p.getZ(i) / size[2] + 0.5;
    const [nx, ny, nz] = [Math.abs(n.getX(i)), Math.abs(n.getY(i)), Math.abs(n.getZ(i))];
    const [u, v] = ny >= nx && ny >= nz ? [x, 1 - z] : nx >= nz ? [n.getX(i) > 0 ? 1 - z : z, y] : [n.getZ(i) > 0 ? x : 1 - x, y];
    uv[i * 2] = u;
    uv[i * 2 + 1] = v;
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return g;
}

type Basic = Exclude<Shape, "tree" | "pine">;
const MAKERS: Record<Basic, () => THREE.BufferGeometry> = {
  box: () => onBase(new THREE.BoxGeometry()),
  plane: () => onBase(new THREE.BoxGeometry()),
  sphere: () => onBase(new THREE.SphereGeometry(0.5, 32, 20)),
  cylinder: () => onBase(new THREE.CylinderGeometry(0.5, 0.5, 1, 32)),
  cone: () => onBase(new THREE.ConeGeometry(0.5, 1, 32)),
  // a ring lying on the ground: outer diameter = width / depth, thickness = height
  torus: () => onBase(new THREE.TorusGeometry(0.35, 0.15, 16, 48).rotateX(-Math.PI / 2).scale(1, 1 / 0.3, 1)),
  ramp,
};
const made = new Map<Basic, THREE.BufferGeometry>();
/** a built-in shape's geometry (shared: don't change it) */
export function shapeGeometry(shape: Basic): THREE.BufferGeometry {
  const known = made.get(shape);
  if (known) return known;
  const g = MAKERS[shape]();
  made.set(shape, g);
  return g;
}

export const rad = (d: number) => (d * Math.PI) / 180;
export const toEuler = (r: Vec3) => new THREE.Euler(rad(r[0]), rad(r[1]), rad(r[2]));

// ───────────── combined shapes ─────────────

let kernel: Promise<ManifoldToplevel> | null = null;
/** Manifold, the geometry kernel that joins and cuts solids: loaded when a scene first needs it. */
const loadKernel = () =>
  (kernel ??= Promise.all([import("manifold-3d"), import("manifold-3d/manifold.wasm?url")])
    .then(([m, wasm]) => m.default({ locateFile: () => wasm.default }))
    .then((k) => {
      k.setup();
      return k;
    })
    .catch((e) => {
      kernel = null;
      throw e;
    }));

export function solidOf(k: ManifoldToplevel, g: THREE.BufferGeometry, at: THREE.Matrix4): Manifold {
  const p = g.getAttribute("position").clone().applyMatrix4(at);
  const triVerts = g.index ? new Uint32Array(g.index.array) : Uint32Array.from({ length: p.count }, (_, i) => i);
  const mesh = new k.Mesh({ numProp: 3, vertProperties: new Float32Array(p.array), triVerts });
  // corners at the same place become one (three.js keeps them apart for the normals); merge() returns the merged mesh
  return new k.Manifold(mesh.merge());
}

function evaluate(k: ManifoldToplevel, csg: Csg, parent: THREE.Matrix4, bin: Manifold[]): Manifold {
  const parts = csg.parts.map((p) => {
    const place = parent.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(...p.position), new THREE.Quaternion().setFromEuler(toEuler(p.rotation)), new THREE.Vector3(1, 1, 1)));
    let m: Manifold;
    if (p.shape === "csg") {
      const s = p.csgSize!;
      m = evaluate(k, p.csg!, place.multiply(new THREE.Matrix4().makeScale(p.size[0] / s[0], p.size[1] / s[1], p.size[2] / s[2])), bin);
    } else m = solidOf(k, shapeGeometry(p.shape), place.multiply(new THREE.Matrix4().makeScale(...p.size)));
    bin.push(m);
    return m;
  });
  const out = csg.op === "join" ? k.Manifold.union(parts) : csg.op === "cut" ? k.Manifold.difference(parts) : k.Manifold.intersection(parts);
  bin.push(out);
  return out;
}

const results = new Map<string, Promise<THREE.BufferGeometry>>();
/** A combined shape's geometry, in a 1 × 1 × 1 box like the others. Kept, so the same shape is computed once. */
export function csgGeometry(csg: Csg, size: Vec3): Promise<THREE.BufferGeometry> {
  const key = JSON.stringify([csg, size]);
  const known = results.get(key);
  if (known) return known;
  const p = loadKernel().then((k) => {
    const bin: Manifold[] = [];
    try {
      const mesh = evaluate(k, csg, new THREE.Matrix4(), bin).getMesh();
      const g = new THREE.BufferGeometry();
      const stride = mesh.numProp;
      const pos = new Float32Array(mesh.triVerts.length * 3);
      mesh.triVerts.forEach((v, i) => pos.set(mesh.vertProperties.subarray(v * stride, v * stride + 3), i * 3));
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      const creased = projectUv(toCreasedNormals(g, rad(35)), size);
      return creased.scale(1 / size[0], 1 / size[1], 1 / size[2]);
    } finally {
      // WebAssembly memory isn't garbage-collected
      for (const m of new Set(bin)) m.delete();
    }
  });
  results.set(key, p);
  if (results.size > 200) results.delete(results.keys().next().value!);
  p.catch(() => results.delete(key));
  return p;
}
