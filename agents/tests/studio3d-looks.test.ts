import assert from "node:assert/strict";
import { test } from "node:test";
import { searchAssets } from "@/lib/studio3d/assets";
import { allLookFiles, groundOf, plantOf, surfaceOf } from "@/lib/studio3d/looks";
import { applyOps, sceneFrom } from "@/lib/studio3d/ops";
import { EMPTY_SCENE, looksUsed } from "@/lib/studio3d/scene-types";

test("older designs get real surfaces from the names of their objects", () => {
  assert.equal(surfaceOf("matte", "wall north", "#f5f5f5", "csg"), "plaster");
  assert.equal(surfaceOf("matte", "hedge west", "#2d5016", "box"), "foliage");
  assert.equal(surfaceOf("matte", "lawn", "#4a7c3a", "plane"), "grass");
  assert.equal(surfaceOf("glass", "pool", "#4da6ff", "box"), "water");
  assert.equal(surfaceOf("brick", "anything", "#aa5533", "box"), "brick");
});

test("what isn't a wall, and what is plain on purpose, stays plain", () => {
  assert.notEqual(surfaceOf("matte", "wall art", "#6a8b9d", "box"), "plaster");
  assert.equal(surfaceOf("plain", "wall north", "#f5f5f5", "box"), null);
  assert.equal(surfaceOf("glass", "window west glass", "#d0e8f0", "box"), null);
});

test("trees and green bushes become plants, always the same one", () => {
  const tree = plantOf("tree", "tree 1", "#3a7c3a", "a");
  assert.ok(tree);
  assert.equal(plantOf("tree", "tree 1", "#3a7c3a", "a"), tree);
  assert.ok(plantOf("sphere", "bush 1", "#3d6b3d", "b"));
  assert.equal(plantOf("sphere", "ball", "#ff0000", "c"), null);
});

test("a published scene takes along the files its look needs, and only known ones", () => {
  const { scene } = applyOps(structuredClone(EMPTY_SCENE), [{ op: "add", object: { kind: "box", name: "wall", material: "brick", position: [0, 0, 0], size: [4, 3, 0.2] } }], () => null);
  const used = looksUsed(scene).map((f) => f[0]);
  const known = allLookFiles().map((f) => f[0]);
  assert.ok(used.includes("look:brick:color") && used.some((k) => k.startsWith("sky:")), used.join(" "));
  assert.ok(groundOf(scene.environment.groundColor) === null || used.some((k) => k.startsWith("look:") && !k.includes("brick")));
  assert.ok(used.every((k) => known.includes(k)));
});

test("soft shadows come on once in an older design, and stay off when turned off", () => {
  const old = structuredClone(EMPTY_SCENE) as unknown as { effects: Record<string, unknown> };
  old.effects = { quality: "medium", bloom: 0, ao: false, vignette: false };
  const first = sceneFrom(old, EMPTY_SCENE);
  assert.equal(first.effects.ao, true);
  assert.equal(sceneFrom({ ...first, effects: { ...first.effects, ao: false } }, EMPTY_SCENE).effects.ao, false);
});

test("a place brings up what it is furnished with", { skip: !searchAssets("sofa").length && "the library isn't downloaded" }, () => {
  const names = searchAssets("build a villa with full greenries and fully designed interior", 80).map((a) => a.name.toLowerCase()).join(" | ");
  for (const w of ["sofa", "bed", "table", "chair", "shrub", "nightstand"]) assert.ok(names.includes(w), `${w} in ${names}`);
  assert.ok(searchAssets("add a tree", 80).length < 20);
});
