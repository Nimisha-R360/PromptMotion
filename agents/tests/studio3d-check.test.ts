// 3D Studio · the check of what the agent built: what rules put right, what they find, and what they leave alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { changedIds, countOf, findFaults, tidy } from "@backend/lib/studio3d/check";
import { applyOps, parseScene } from "@backend/lib/studio3d/ops";
import { EMPTY_SCENE, type Scene, type Vec3 } from "@backend/lib/studio3d/scene-types";
import { cleanWanted, runStudio3dTurn } from "@agents/studio3d/agent";

const natural: Record<string, Vec3> = { chair: [0.5, 1, 0.5] };
const build = (ops: unknown[], from: Scene = EMPTY_SCENE) => {
  const r = applyOps(from, ops, (id) => natural[id] ?? null);
  assert.deepEqual(r.skipped, []);
  return r.scene;
};
const add = (name: string, position: Vec3, size: Vec3, more: object = {}) => ({ op: "add", object: { id: name.replace(/ /g, "-"), name, kind: "box", position, size, ...more } });
/** a 6 x 6 m room with an uncut south wall, a front door in it, and a sofa */
const room = (door = true) =>
  build([
    add("north wall", [0, 0, -3], [6, 3, 0.2]),
    add("south wall", [0, 0, 3], [6, 3, 0.2]),
    add("west wall", [-3, 0, 0], [0.2, 3, 6]),
    add("east wall", [3, 0, 0], [0.2, 3, 6]),
    ...(door ? [add("front door", [0, 0, 3], [1.1, 2.1, 0.06])] : []),
    add("sofa", [0, 0, -2], [2, 0.8, 0.9]),
    { op: "game", game: { start: [0, 0, 8] } },
  ]);
const get = (s: Scene, id: string) => s.objects.find((o) => o.id === id)!;
const types = (s: Scene, id: string) => (get(s, id).components.behaviours ?? []).map((b) => b.type);

test("a door that is only a box shuts the room; put right, it opens in a real doorway", () => {
  const s = room();
  assert.match(findFaults(s).find((f) => f.key.startsWith("access"))!.text, /"sofa".*can't be reached/);
  const r = tidy(s);
  assert.deepEqual(types(r.scene, "front-door"), ["door"]);
  assert.equal(get(r.scene, "front-door").components.behaviours![0].params.style, "swing away");
  assert.equal(get(r.scene, "south-wall").components.mesh!.shape, "csg");
  assert.deepEqual(findFaults(r.scene), []);
  assert.ok("scene" in parseScene(r.scene));
  assert.deepEqual(tidy(r.scene).done, [], "nothing is done twice");
});

test("a room without any door is reported, not guessed", () => {
  const r = tidy(room(false));
  assert.ok(findFaults(r.scene).some((f) => f.key.startsWith("access") && f.serious));
});

test("a window is cut into its wall, also one that runs north-south; two in one wall stay one cut", () => {
  const s = build([add("window 1", [3, 1, -1], [0.05, 1, 1], { material: "glass" }), add("window 2", [3, 1, 1], [0.05, 1, 1], { material: "glass" })], room());
  const wall = get(tidy(s).scene, "east-wall").components.mesh!;
  assert.equal(wall.csg!.op, "cut");
  assert.equal(wall.csg!.parts.length, 3);
  assert.deepEqual(wall.csg!.parts[1].position, [0, 1, -1]);
});

test("things get the use they have in real life, parts and pictures don't", () => {
  const s = build([
    add("bedroom bed", [0, 0, 0], [1.6, 0.6, 2]),
    add("table lamp", [4, 0, 0], [0.2, 0.5, 0.2]),
    add("tv", [6, 0, 0], [1.2, 0.7, 0.05], { material: "glossy" }),
    add("tv console", [6, 0, 2], [1.6, 0.5, 0.4]),
    add("chair leg", [8, 0, 0], [0.4, 0.4, 0.4]),
    add("swimming pool", [12, 0, 0], [4, 0.4, 3], { material: "water", color: "#3f8fbf" }),
    add("locked door", [16, 0, 0], [1, 2, 0.05]),
  ]);
  const { scene } = tidy(s);
  assert.deepEqual(types(scene, "bedroom-bed"), ["seat"]);
  assert.deepEqual(types(scene, "table-lamp"), ["switch"]);
  assert.ok(scene.objects.some((o) => o.parent === "table-lamp" && o.components.light));
  assert.deepEqual(types(scene, "tv"), ["switch"]);
  for (const id of ["tv-console", "chair-leg", "locked-door"]) assert.deepEqual(types(scene, id), []);
  assert.equal(get(scene, "swimming-pool").components.collider, undefined);
});

test("placement: overlaps, wrong sizes, floating things, a stove on a counter, a pool like a block", () => {
  const s = build([
    add("wardrobe", [0, 0, 0], [1.5, 2, 0.6]),
    add("desk", [0.2, 0, 0.1], [1.4, 0.75, 0.6]),
    add("bed", [5, 0, 0], [0.6, 0.5, 1]),
    add("cabinet", [8, 1, 0], [1, 1, 0.5]),
    add("kitchen counter", [12, 0, 0], [2, 0.9, 0.7]),
    add("stove", [12, 0.9, 0], [0.6, 0.8, 0.6]),
    add("pool", [20, 0, 0], [6, 1.1, 4], { material: "water", color: "#3f8fbf" }),
  ]);
  const kinds = findFaults(s).map((f) => f.key.split(":")[0]);
  for (const k of ["overlap", "size", "float", "on", "water"]) assert.ok(kinds.includes(k), `${k} in ${kinds}`);
  assert.ok(!findFaults(build([add("table", [0, 0, 0], [1.6, 0.75, 1]), add("chair 1", [0, 0, 0.6], [0.5, 1, 0.5])])).length, "a chair at a table is fine");
});

test("what was asked for is counted by name", () => {
  const s = build([1, 2, 3].map((n) => add(`dining chair ${n}`, [n * 2, 0, 0], [0.5, 1, 0.5])));
  assert.equal(countOf(s, "dining chairs"), 3);
  const f = findFaults(s, [{ item: "dining chair", count: 6 }, { item: "bookshelf", count: 1 }]);
  assert.match(f[0].text, /6 × dining chair; there are 3/);
  assert.equal(f.length, 2);
  assert.equal(findFaults(build([add("book shelf", [0, 0, 0], [1, 2, 0.3])]), [{ item: "bookshelf", count: 1 }]).length, 0);
  assert.deepEqual(cleanWanted([{ item: " sofa ", count: "2" }, { item: "" }, null, { item: "tv", count: 0 }]), [{ item: "sofa", count: 2 }]);
});

test("only what a message added or changed is touched", () => {
  const before = room();
  const after = build([add("red box", [0, 0, 6], [1, 1, 1])], before);
  const ids = changedIds(before, after);
  assert.deepEqual([...ids], ["red-box"]);
  assert.deepEqual(tidy(after, ids).scene, after);
});

/** a turn with these answers instead of a model's; `asked` collects what it was asked */
const turn = async (scene: Scene, message: string, answers: object[]) => {
  const asked: string[] = [];
  const chat = (async (o: { messages: { content: string }[] }) => {
    asked.push(o.messages.at(-1)!.content);
    const next = answers.shift();
    if (!next) throw new Error("asked too often");
    return next;
  }) as unknown as NonNullable<Parameters<typeof runStudio3dTurn>[0]["chat"]>;
  return { asked, r: await runStudio3dTurn({ userId: "nobody", scene, message, history: [], assets: [], assetSize: (id) => natural[id] ?? null, chat }) };
};
const chairs = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => add(`dining chair ${from + i}`, [(from + i) * 2, 0, 0], [0.5, 1, 0.5]));

test("a clean build asks the model once; a faulty one is repaired with a list of what is wrong", async () => {
  const clean = await turn(EMPTY_SCENE, "two chairs", [{ reply: "ok", ops: chairs(1, 2), wanted: [{ item: "dining chair", count: 2 }] }]);
  assert.equal(clean.asked.length, 1);
  assert.deepEqual(clean.r.faults, []);

  const { asked, r } = await turn(EMPTY_SCENE, "four chairs", [
    { reply: "Four chairs.", ops: chairs(1, 2), wanted: [{ item: "dining chair", count: 4 }] },
    { reply: "", ops: [{ op: "clear" }, ...chairs(3, 4)] },
  ]);
  assert.match(asked[1], /asked for 4 × dining chair; there are 2/);
  assert.equal(countOf(r.scene, "dining chair"), 4);
  assert.equal(r.reply, "Four chairs.");
  assert.deepEqual(r.faults, []);
  assert.match(r.fixed.join(), /agent correct 1 thing/);
});

test("a repair that makes nothing better, or fails, is thrown away and the fault is told", async () => {
  for (const second of [[{ reply: "", ops: [{ op: "remove", id: "dining-chair-1" }] }], []]) {
    const { r } = await turn(EMPTY_SCENE, "four chairs", [{ reply: "ok", ops: chairs(1, 2), wanted: [{ item: "dining chair", count: 4 }] }, ...second]);
    assert.equal(countOf(r.scene, "dining chair"), 2);
    assert.match(r.faults.join(), /4 × dining chair/);
  }
});

test("old faults in a design don't set off a repair, and stay as they are", async () => {
  const before = room();
  const { asked, r } = await turn(before, "add a red box outside", [{ reply: "ok", ops: [add("red box", [0, 0, 6.5], [0.5, 0.5, 0.5])], wanted: [{ item: "red box", count: 1 }] }]);
  assert.equal(asked.length, 1);
  assert.deepEqual(r.scene.objects.slice(0, before.objects.length), before.objects);
});
