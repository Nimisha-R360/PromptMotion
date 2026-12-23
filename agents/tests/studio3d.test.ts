// 3D Studio · scene operations (backend/lib/studio3d/ops.ts): the agent's proposed changes are checked and clamped
// before they touch a design. Pure functions: no model, no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyOps, cleanBehaviour, parseScene, sceneFrom } from "@backend/lib/studio3d/ops";
import { combine, degreesOf, groupObjects, quatOf, reparent, sceneBox, ungroup, worldTransforms } from "@backend/lib/studio3d/scene-math";
import { EMPTY_SCENE, LIMITS, filesUsed, kindOf, type Scene, type Vec3 } from "@backend/lib/studio3d/scene-types";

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
  assert.deepEqual(a.components.mesh?.size, [10, 30, 10]); // negative size made positive
  assert.deepEqual(a.rotation, [0, 90, 0]); // degrees wrapped
  assert.equal(a.components.material?.color, "#ff0000");
  assert.equal(a.components.material?.preset, "matte");
  assert.ok(a.components.collider);
  assert.deepEqual(b.components.mesh?.size, [1, 1, 1]);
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
  assert.equal(scene.objects[0].components.material?.color, "#00ff00");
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
  assert.deepEqual(scene.objects[0].components.mesh?.size, [1, 1.8, 1]); // scaled ×2 to fit the height asked for
  assert.equal(kindOf(scene.objects[1]), "asset"); // kind inferred from `asset`
  assert.deepEqual(scene.objects[1].components.mesh?.size, [0.5, 0.9, 0.5]); // natural size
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
  for (let i = 0; i < 12; i++) scene = applyOps(scene, ops, assetSize).scene;
  assert.equal(scene.objects.length, LIMITS.objects);
});

test("a plane always lies flat", () => {
  const { scene } = applyOps(empty(), [{ op: "add", object: { id: "lot", kind: "plane", size: [80, 10, 1] } }], assetSize);
  assert.deepEqual(scene.objects[0].components.mesh?.size, [80, 0.02, 1]);
});

test("sceneFrom: a stored scene that isn't a scene falls back", () => {
  assert.deepEqual(sceneFrom({ version: 2 }, EMPTY_SCENE), EMPTY_SCENE);
  assert.deepEqual(sceneFrom(null, EMPTY_SCENE), EMPTY_SCENE);
  const ok = applyOps(empty(), [{ op: "add", object: { kind: "box" } }], assetSize).scene;
  assert.deepEqual(sceneFrom(ok, EMPTY_SCENE), ok);
});

const near = (a: readonly number[], b: readonly number[], why?: string) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 0.01, `${why ?? ""} ${a} ≠ ${b}`));

test("format 1 designs are upgraded when they are read", () => {
  const v1 = {
    version: 1,
    environment: { sky: "day", groundColor: "#7a8b6f", groundSize: 200, fog: false },
    objects: [{ id: "a", name: "A", kind: "asset", asset: "ph-chair", position: [1, 0, 2], rotation: [0, 90, 0], size: [1, 2, 1], color: "#ff0000", material: "metal", solid: true }],
  };
  const s = sceneFrom(v1, EMPTY_SCENE);
  assert.equal(s.version, 2);
  assert.deepEqual(s.objects[0].components.mesh, { shape: "model", size: [1, 2, 1], asset: "ph-chair" });
  assert.deepEqual(s.objects[0].components.material, { preset: "metal", color: "#ff0000" });
  assert.deepEqual(s.game, EMPTY_SCENE.game);
  assert.ok("scene" in parseScene(s), "the upgraded scene can be saved");
});

test("parseScene refuses loops, missing parents and duplicate ids, and clamps the rest", () => {
  const { scene } = applyOps(empty(), [{ op: "add", object: { id: "a", kind: "box" } }, { op: "add", object: { id: "b", kind: "box", parent: "a" } }], assetSize);
  assert.equal(scene.objects[1].parent, "a");
  const loop = structuredClone(scene);
  loop.objects[0].parent = "b";
  assert.ok("error" in parseScene(loop));
  const lost = structuredClone(scene);
  lost.objects[1].parent = "gone";
  assert.ok("error" in parseScene(lost));
  const twice = structuredClone(scene);
  twice.objects[1].id = "a";
  twice.objects[1].parent = null;
  assert.ok("error" in parseScene(twice));
  const far = structuredClone(scene);
  far.objects[0].position = [1e9, 0, 0];
  far.game.lives = -4;
  const ok = parseScene(far);
  assert.ok("scene" in ok);
  assert.equal(ok.scene.objects[0].position[0], LIMITS.coord);
  assert.equal(ok.scene.game.lives, 1);
});

test("rotations survive the trip through quaternions", () => {
  for (const r of [[0, 0, 0], [30, 0, 0], [0, 200, 0], [10, 20, 30], [350, 45, 120]] as Vec3[]) {
    const q = quatOf(r);
    const back = quatOf(degreesOf(q));
    // the same turn may have the opposite sign
    assert.ok(Math.abs(Math.abs(q.reduce((n, v, i) => n + v * back[i], 0)) - 1) < 1e-4, String(r));
  }
});

test("grouping, moving into a parent and ungrouping leave everything where it is", () => {
  const { scene } = applyOps(
    empty(),
    [
      { op: "add", object: { id: "a", kind: "box", position: [2, 0, 0], rotation: [0, 30, 0] } },
      { op: "add", object: { id: "b", kind: "box", position: [6, 3, 4] } },
    ],
    assetSize,
  );
  const before = worldTransforms(scene.objects);
  const g = groupObjects(scene, ["a", "b"])!;
  g.scene.objects.find((o) => o.id === g.id)!.rotation = [0, 0, 0];
  const grouped = worldTransforms(g.scene.objects);
  for (const id of ["a", "b"]) near(grouped.get(id)!.position, before.get(id)!.position, "grouped");
  assert.equal(g.scene.objects.find((o) => o.id === "a")!.parent, g.id);
  const turned = structuredClone(g.scene);
  turned.objects.find((o) => o.id === g.id)!.rotation = [0, 90, 0];
  const world = worldTransforms(turned.objects);
  const out = worldTransforms(reparent(turned.objects, "b", null));
  near(out.get("b")!.position, world.get("b")!.position, "taken out");
  const apart = ungroup(turned, g.id);
  assert.equal(apart.objects.length, 2);
  near(worldTransforms(apart.objects).get("a")!.position, world.get("a")!.position, "ungrouped");
});

test("combine: cut, join and overlap keep the place; what can't be combined says why", () => {
  const { scene } = applyOps(
    empty(),
    [
      { op: "add", object: { id: "wall", kind: "box", position: [5, 0, 0], size: [4, 3, 0.3] } },
      { op: "add", object: { id: "hole", kind: "box", position: [5, 1, 0], size: [1, 1, 1] } },
      { op: "add", object: { id: "tree", kind: "tree" } },
    ],
    assetSize,
  );
  const cut = combine(scene, ["wall", "hole"], "cut");
  assert.ok(typeof cut !== "string");
  assert.equal(cut.scene.objects.length, 2);
  const wall = cut.scene.objects.find((o) => o.id === "wall")!;
  assert.deepEqual(wall.position, [5, 0, 0]);
  assert.deepEqual(wall.components.mesh?.size, [4, 3, 0.3]);
  assert.deepEqual(wall.components.mesh?.csg?.parts[1].position, [0, 1, 0]);
  assert.ok("scene" in parseScene(cut.scene));
  const join = combine(scene, ["wall", "hole"], "join");
  assert.ok(typeof join !== "string");
  assert.deepEqual(join.scene.objects[0].components.mesh?.size, [4, 3, 1]);
  assert.match(String(combine(scene, ["wall", "tree"], "cut")), /only solid/);
  const { skipped, applied } = applyOps(scene, [{ op: "combine", ids: ["wall", "hole"], how: "cut" }, { op: "combine", ids: ["wall", "hole"], how: "cut" }], assetSize);
  assert.equal(applied, 1);
  assert.match(skipped[0], /doesn't exist/);
});

test("behaviours get every setting, in range; unknown ones are refused", () => {
  assert.deepEqual(cleanBehaviour({ type: "spin", speed: 99999 }), { type: "spin", params: { axis: "y", speed: 1440 } });
  assert.deepEqual(cleanBehaviour({ type: "spin", params: { axis: "q", speed: "20" } }), { type: "spin", params: { axis: "y", speed: 20 } });
  assert.equal(cleanBehaviour({ type: "explode" }), null);
  const { scene, skipped } = applyOps(
    empty(),
    [
      { op: "add", object: { id: "coin", kind: "cylinder", solid: false, behaviours: [{ type: "collect", points: 5 }, { type: "spin" }] } },
      { op: "add", object: { id: "bad", kind: "box", behaviours: [{ type: "explode" }] } },
      { op: "add", object: { id: "ball", kind: "sphere", body: "dynamic", mass: 3 } },
      { op: "game", game: { player: "third", targetScore: 5 } },
    ],
    assetSize,
  );
  assert.equal(skipped.length, 1);
  assert.equal(scene.objects[0].components.behaviours?.[0].params.points, 5);
  assert.equal(scene.objects[1].components.body?.mass, 3);
  assert.equal(scene.game.player, "third");
  assert.equal(scene.game.speed, EMPTY_SCENE.game.speed);
  assert.ok("scene" in parseScene(scene));
});

test("sceneBox and filesUsed look at everything in the scene", () => {
  assert.equal(sceneBox([]), null);
  const { scene } = applyOps(empty(), [{ op: "add", object: { id: "c", asset: "ph-chair", position: [10, 0, 0] } }], assetSize);
  near(sceneBox(scene.objects)!.max, [10.25, 0.9, 0.25]);
  scene.objects[0].components.audio = { media: "snd1", volume: 1, loop: true, autoplay: true, distance: 0 };
  scene.objects[0].components.material!.map = { media: "pic1", type: "image", repeat: [1, 1] };
  scene.objects.push({ ...structuredClone(scene.objects[0]), id: "m", components: { mesh: { shape: "model", asset: "my-mod1", size: [1, 1, 1] } } });
  assert.deepEqual(filesUsed(scene), { assets: ["ph-chair"], media: ["pic1", "snd1", "mod1"] });
});

test("an object without an id can be meant by its name, unless several have that name", () => {
  const box = (name: string, id?: string) => ({ op: "add", object: { ...(id ? { id } : {}), name, kind: "box", position: [0, 0, 0], size: [2, 3, 0.2] } });
  const cut = applyOps(structuredClone(EMPTY_SCENE), [box("inner wall", "wall"), box("doorway living-kitchen"), { op: "combine", ids: ["wall", "doorway_living_kitchen"], how: "cut" }], () => null);
  assert.deepEqual(cut.skipped, []);
  assert.equal(cut.scene.objects.length, 1);
  const two = applyOps(structuredClone(EMPTY_SCENE), [box("crate"), box("crate"), { op: "remove", id: "crate" }], () => null);
  assert.equal(two.scene.objects.length, 2);
  assert.equal(two.skipped.length, 1);
});
