// 3D Studio · shapes that are joined and cut must be closed solids for the geometry kernel.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import Module from "manifold-3d";
import { shapeGeometry, solidOf } from "../src/components/studio3d/engine/shapes";

test("every basic shape is a solid the kernel accepts, and a doorway can be cut", async () => {
  const k = await Module();
  k.setup();
  const place = (x: number, y: number, z: number) => new THREE.Matrix4().makeScale(x, y, z);
  for (const s of ["box", "plane", "sphere", "cylinder", "cone", "torus", "ramp"] as const) assert.ok(solidOf(k, shapeGeometry(s), place(2, 3, 0.5)).volume() > 0, s);
  const wall = solidOf(k, shapeGeometry("box"), place(8, 2.5, 0.2));
  const doorway = solidOf(k, shapeGeometry("box"), place(1.2, 2.2, 0.4));
  assert.ok(Math.abs(k.Manifold.difference([wall, doorway]).volume() - (8 * 2.5 - 1.2 * 2.2) * 0.2) < 1e-4);
});
