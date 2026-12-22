// 3D Studio · scene operations (backend/lib/studio3d/ops.ts): the agent's proposed changes are checked and clamped
// before they touch a design. Pure functions: no model, no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyOps, sceneFrom } from "@backend/lib/studio3d/ops";
import { EMPTY_SCENE, LIMITS, type Scene, type Vec3 } from "@backend/lib/studio3d/scene-types";

const SIZES: Record<string, Vec3> = { "ph-chair": [0.5, 0.9, 0.5] };
const assetSize = (id: string) => SIZES[id] ?? null;
const empty = (): Scene => structuredClone(EMPTY_SCENE);

test("add: defaults, clamping and generated ids", () => {
  const { scene, applied, skipped } = applyOps(
    empty(),
    [
      { op: "add", object: { name: "Tower", kind: "box", position: [5000, 0, -3], size: [10, -30, 10], rotation: [0, 450, 0], color: "FF0000" } },
      { op: "add", object: { name: "Tower", kind: "box" } },
    ],
    assetSize,
  );
  assert.equal(applied, 2);
  assert.deepEqual(skipped, []);
  const [a, b] = scene.objects;
  assert.equal(a.id, "tower-1");
  assert.equal(b.id, "tower-2");
  assert.deepEqual(a.position, [LIMITS.coord, 0, -3]);
  assert.deepEqual(a.size, [10, 30, 10]); // negative size made positive
  assert.deepEqual(a.rotation, [0, 90, 0]); // degrees wrapped
  assert.equal(a.color, "#ff0000");
  assert.equal(a.material, "matte");
  assert.equal(a.solid, true);
  assert.deepEqual(b.size, [1, 1, 1]);
});

test("the agent's own id is kept (so later ops can refer to it) unless it's taken or malformed", () => {
  const { scene } = applyOps(
    empty(),
    [
      { op: "add", object: { id: "lobby", name: "Lobby", kind: "box" } },
      { op: "add", object: { id: "lobby", name: "Lobby", kind: "box" } },
      { op: "add", object: { id: "bad id!", name: "Hall", kind: "box" } },
      { op: "update", id: "lobby", object: { color: "#00ff00" } },
    ],
    assetSize,
  );
  assert.deepEqual(
    scene.objects.map((o) => o.id),
    ["lobby", "lobby-1", "hall-1"],
  );
  assert.equal(scene.objects[0].color, "#00ff00");
});

test("assets: unknown ids are skipped; size keeps the model's proportions", () => {
  const { scene, skipped } = applyOps(
    empty(),
    [
      { op: "add", object: { kind: "asset", asset: "ph-missing" } },
      { op: "add", object: { kind: "asset", asset: "ph-chair", size: [10, 1.8, 10] } },
      { op: "add", object: { asset: "ph-chair" } },
    ],
    assetSize,
  );
  assert.equal(skipped.length, 1);
  assert.match(skipped[0], /no asset "ph-missing"/);
  assert.deepEqual(scene.objects[0].size, [1, 1.8, 1]); // scaled ×2 to fit the height asked for
  assert.equal(scene.objects[1].kind, "asset"); // kind inferred from `asset`
  assert.deepEqual(scene.objects[1].size, [0.5, 0.9, 0.5]); // natural size
});

test("update, remove, repeat, environment and clear", () => {
  let { scene } = applyOps(empty(), [{ op: "add", object: { id: "tree", name: "Tree", kind: "tree", position: [0, 0, 0] } }], assetSize);
  ({ scene } = applyOps(
    scene,
    [
      { op: "repeat", id: "tree", count: 3, offset: [6, 0, 0] },
      { op: "update", id: "tree", object: { position: [0, 0, 5] } },
      { op: "environment", environment: { sky: "sunset", groundSize: 1, fog: true } },
    ],
    assetSize,
  ));
  assert.equal(scene.objects.length, 4);
  assert.deepEqual(
    scene.objects.map((o) => o.position[0]),
    [0, 6, 12, 18],
  );
  assert.deepEqual(scene.objects[0].position, [0, 0, 5]);
  assert.equal(scene.environment.sky, "sunset");
  assert.equal(scene.environment.groundSize, 10); // clamped
  assert.equal(scene.environment.fog, true);

  const removed = applyOps(scene, [{ op: "remove", id: "tree" }, { op: "remove", id: "nope" }], assetSize);
  assert.equal(removed.scene.objects.length, 3);
  assert.equal(removed.applied, 1);
  assert.match(removed.skipped[0], /no object "nope"/);

  const cleared = applyOps(scene, [{ op: "clear" }], assetSize);
  assert.equal(cleared.scene.objects.length, 0);
});

test("invalid operations are skipped, the original scene is never changed", () => {
  const original = empty();
  const { scene, applied, skipped } = applyOps(original, [{ op: "explode" }, null, { op: "add", object: { kind: "dragon" } }, { op: "add", object: { position: [1, 2] } }], assetSize);
  assert.equal(applied, 0);
  assert.equal(skipped.length, 4);
  assert.equal(scene.objects.length, 0);
  assert.deepEqual(original, EMPTY_SCENE);
});

test("the object limit holds, also for repeat", () => {
  const ops = [{ op: "add", object: { id: "post", kind: "cylinder" } }, { op: "repeat", id: "post", count: 100, offset: [1, 0, 0] }];
  let scene = empty();
  for (let i = 0; i < 6; i++) scene = applyOps(scene, ops, assetSize).scene;
  assert.equal(scene.objects.length, LIMITS.objects);
});

test("a plane always lies flat", () => {
  const { scene } = applyOps(empty(), [{ op: "add", object: { id: "lot", kind: "plane", size: [80, 10, 1] } }], assetSize);
  assert.deepEqual(scene.objects[0].size, [80, 0.02, 1]);
});

test("sceneFrom: a stored scene that isn't a scene falls back", () => {
  assert.deepEqual(sceneFrom({ version: 2 }, EMPTY_SCENE), EMPTY_SCENE);
  assert.deepEqual(sceneFrom(null, EMPTY_SCENE), EMPTY_SCENE);
  const ok = applyOps(empty(), [{ op: "add", object: { kind: "box" } }], assetSize).scene;
  assert.equal(sceneFrom(ok, EMPTY_SCENE), ok);
});
