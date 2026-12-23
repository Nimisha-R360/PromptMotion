// 3D Studio · the game simulation (physics, player, behaviours, scripts), run without a browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { applyOps } from "@backend/lib/studio3d/ops";
import { DEFAULT_BODY, EMPTY_SCENE, type Scene } from "@backend/lib/studio3d/scene-types";
import { Sandbox } from "../src/components/studio3d/engine/sandbox";
import { shapeGeometry, toEuler } from "../src/components/studio3d/engine/shapes";
import { Sim, animTime, noInput, type Input } from "../src/components/studio3d/engine/sim";

function scene(ops: unknown[], game: Partial<Scene["game"]> = {}): Scene {
  const r = applyOps(structuredClone(EMPTY_SCENE), ops, () => null);
  assert.deepEqual(r.skipped, []);
  return { ...r.scene, game: { ...r.scene.game, start: [0, 0, 0], ...game } };
}

/** the drawn tree, as the page would make it */
function draw(s: Scene) {
  const root = new THREE.Scene();
  const nodes = new Map<string, THREE.Object3D>();
  for (const o of s.objects) {
    const g = new THREE.Group();
    g.userData = { id: o.id };
    g.position.set(...o.position);
    g.rotation.copy(toEuler(o.rotation));
    g.scale.set(...o.scale);
    g.visible = o.visible;
    const m = o.components.mesh;
    if (m && !["tree", "pine", "model", "csg"].includes(m.shape)) {
      const mesh = new THREE.Mesh(shapeGeometry(m.shape as "box"), new THREE.MeshStandardMaterial());
      mesh.scale.set(...m.size);
      g.add(mesh);
    }
    nodes.set(o.id, g);
  }
  for (const o of s.objects) (o.parent ? nodes.get(o.parent)! : root).add(nodes.get(o.id)!);
  root.updateMatrixWorld(true);
  return nodes;
}

async function play(s: Scene) {
  const nodes = draw(s);
  const sim = await Sim.create(s, nodes);
  const go = (seconds: number, input: Partial<Input> = {}) => {
    for (let i = 0; i < seconds * 60; i++) sim.step(1 / 60, { ...noInput(), ...input, interact: !!input.interact && i === 0 });
  };
  return { sim, nodes, go };
}
const close = (a: number, b: number, by = 0.15) => assert.ok(Math.abs(a - b) < by, `${a} isn't about ${b}`);

test("the player walks at the set speed, runs, jumps and lands", async () => {
  const { sim, go } = await play(scene([], { speed: 4 }));
  go(0.5);
  close(sim.feet.y, 0, 0.06);
  go(1, { forward: 1 });
  assert.ok(sim.feet.z < -3.4 && sim.feet.z > -4.2, `walked to ${sim.feet.z}`);
  const z = sim.feet.z;
  go(1, { forward: 1, run: true });
  assert.ok(z - sim.feet.z > 7);
  go(0.25, { jump: true });
  assert.ok(sim.feet.y > 0.5, `jumped to ${sim.feet.y}`);
  go(2);
  close(sim.feet.y, 0, 0.06);
});

test("walls stop the player, steps don't, and things without a collider let them through", async () => {
  const wall = scene([{ op: "add", object: { kind: "box", position: [0, 0, -3], size: [10, 3, 0.4] } }]);
  const a = await play(wall);
  a.go(3, { forward: 1 });
  close(a.sim.feet.z, -2.5, 0.1);
  const ghost = await play(scene([{ op: "add", object: { kind: "box", position: [0, 0, -3], size: [10, 3, 0.4], solid: false } }]));
  ghost.go(2, { forward: 1 });
  assert.ok(ghost.sim.feet.z < -6);
  const step = await play(scene([{ op: "add", object: { kind: "box", position: [0, 0, -5], size: [6, 0.3, 6] } }]));
  step.go(1.3, { forward: 1 });
  close(step.sim.feet.y, 0.3, 0.06);
});

test("coins give points and disappear; enough of them wins", async () => {
  const { sim, nodes, go } = await play(scene([{ op: "add", object: { id: "coin", kind: "sphere", solid: false, position: [0, 0.5, -2], behaviours: [{ type: "collect", points: 5 }, { type: "spin" }, { type: "hover" }] } }], { targetScore: 5 }));
  go(0.1);
  assert.equal(sim.hud.score, 0);
  go(1, { forward: 1 });
  assert.equal(sim.hud.score, 5);
  assert.equal(nodes.get("coin")!.visible, false);
  assert.equal(sim.hud.phase, "won");
});

test("danger costs lives, then the game; the player starts again at the start", async () => {
  const { sim, go } = await play(scene([{ op: "add", object: { kind: "plane", position: [0, 0, -4], size: [4, 1, 4], behaviours: [{ type: "hazard" }] } }], { lives: 2 }));
  go(1, { forward: 1 });
  assert.equal(sim.hud.lives, 1);
  assert.ok(sim.feet.z > -2.2, "back at the start");
  go(4, { forward: 1 });
  assert.equal(sim.hud.phase, "lost");
});

test("a door opens for the player, lets them through and shuts again", async () => {
  const doors = (opens: string) => [
    { op: "add", object: { kind: "box", position: [-3, 0, -4], size: [5, 3, 0.2] } },
    { op: "add", object: { kind: "box", position: [3, 0, -4], size: [5, 3, 0.2] } },
    { op: "add", object: { id: "door", kind: "box", position: [0, 0, -4], size: [1, 2.2, 0.1], behaviours: [{ type: "door", opens, style: "slide", seconds: 0.4 }] } },
  ];
  const near = await play(scene(doors("near")));
  near.go(3, { forward: 1 });
  assert.ok(near.sim.feet.z < -6, `walked through (${near.sim.feet.z})`);
  near.go(2, { forward: 1 });
  close(near.nodes.get("door")!.position.x, 0, 0.02);
  const press = await play(scene(doors("interact")));
  press.go(2, { forward: 1 });
  close(press.sim.feet.z, -3.5, 0.2);
  assert.equal(press.sim.hud.prompt, "Open");
  press.go(0.6, { interact: true });
  assert.equal(press.sim.hud.prompt, "Close");
  press.go(2, { forward: 1 });
  assert.ok(press.sim.feet.z < -6);
});

test("a lift carries the player up", async () => {
  const { sim, go } = await play(scene([{ op: "add", object: { kind: "box", position: [0, 0, 0], size: [3, 0.2, 3], behaviours: [{ type: "patrol", by: [0, 4, 0], seconds: 3 }] } }], { start: [0, 0.3, 0] }));
  go(3);
  close(sim.feet.y, 4.2, 0.2);
});

test("things fall, pile up, and hang from joints", async () => {
  const s = scene([
    { op: "add", object: { id: "box", kind: "box", position: [5, 6, 0], body: "dynamic" } },
    { op: "add", object: { id: "lamp", kind: "box", position: [-5, 3, 0], size: [0.3, 1, 0.3], rotation: [0, 0, 60], body: "dynamic" } },
  ]);
  s.objects[1].components.joint = { type: "ball", to: null, axis: "x", anchor: [0, 1, 0] };
  s.objects[1].components.body = { ...DEFAULT_BODY };
  const { nodes, go } = await play(s);
  const top = nodes.get("lamp")!.localToWorld(new THREE.Vector3(0, 1, 0));
  go(4);
  close(nodes.get("box")!.position.y, 0, 0.05);
  close(nodes.get("lamp")!.localToWorld(new THREE.Vector3(0, 1, 0)).distanceTo(top), 0, 0.1);
  assert.ok(nodes.get("lamp")!.position.y > 1, "still hanging");
});

test("animations repeat as set, and move what is in the object too", async () => {
  assert.equal(animTime({ duration: 2, repeat: "once" }, 5), 2);
  assert.equal(animTime({ duration: 2, repeat: "loop" }, 5), 1);
  assert.equal(animTime({ duration: 2, repeat: "pingpong" }, 3), 1);
  const s = scene([{ op: "add", object: { id: "a", kind: "box", position: [3, 0, 0] } }, { op: "add", object: { id: "b", kind: "box", parent: "a", position: [0, 1, 0] } }]);
  s.objects[0].components.animation = { duration: 2, repeat: "once", autoplay: true, keys: [{ t: 0, position: [3, 0, 0] }, { t: 2, position: [3, 0, -8] }] };
  const { nodes, go } = await play(s);
  go(1);
  close(nodes.get("b")!.getWorldPosition(new THREE.Vector3()).z, -4, 0.2);
  go(2);
  close(nodes.get("b")!.getWorldPosition(new THREE.Vector3()).z, -8, 0.05);
});

test("a chaser reaches the player and costs a life", async () => {
  const { sim, nodes, go } = await play(scene([{ op: "add", object: { id: "ghost", kind: "sphere", position: [0, 0, -6], behaviours: [{ type: "chase", speed: 3 }] } }]));
  go(1);
  assert.ok(nodes.get("ghost")!.position.z > -3.4);
  go(1.5);
  assert.equal(sim.hud.lives, 2);
});

test("removing something while others are inside it doesn't break the physics", async () => {
  const { sim, go } = await play(scene([{ op: "add", object: { id: "cart", kind: "box", position: [4, 0, 0], body: "dynamic" } }, { op: "add", object: { id: "load", kind: "box", parent: "cart", position: [0, 1, 0] } }]));
  go(0.5);
  sim.obey([["remove", "cart"]]);
  go(0.5);
  sim.obey([["place", "load", 0, 0, 0]]);
  go(0.1);
});

// ───────────── scripts ─────────────

const things = [{ id: "a", name: "Lamp", p: [0, 0, 0] }, { id: "b", name: "Ball", p: [3, 0, 0] }];
const tick = (t: object = {}) => ({ dt: 0.016, time: 1, score: 0, moved: [], gone: [], events: [], ...t });

test("scripts: starting, keys, touches, timers, messages and other objects", async () => {
  const { sandbox, first } = await Sandbox.create(things, [
    { id: "a", name: "Lamp", code: `onStart(() => { self.setColor("#ff0000"); find("ball").move(1, 0, 0); });\nonKey("KeyF", () => send("flash", 7));\nafter(2, () => game.addScore(3));\nonTouch((o) => log(o === player ? "player" : o.name));` },
    { id: "b", name: "Ball", code: `onMessage("flash", (n) => game.say("got " + n));` },
  ]);
  assert.deepEqual(first, []);
  assert.deepEqual(sandbox.tick(tick() as never), [["color", "a", "#ff0000"], ["place", "b", 4, 0, 0]]);
  const out = sandbox.tick(tick({ time: 1.5, events: [["down", "KeyF"], ["touch", "a", "b", "Ball"], ["touch", "a", "player", "player"]] }) as never);
  assert.ok(out.some((c) => c[0] === "say" && c[2] === "got 7"));
  assert.deepEqual(out.filter((c) => c[0] === "log").map((c) => c[2]), ["Ball", "player"]);
  assert.deepEqual(sandbox.tick(tick({ time: 2.5 }) as never), [["score", "", 3]]);
  sandbox.dispose();
});

test("scripts can't reach anything outside, and mistakes and endless loops are contained", async () => {
  const { sandbox, first } = await Sandbox.create(things, [
    { id: "a", name: "Lamp", code: `log(typeof window, typeof fetch, typeof document, typeof process, typeof require, typeof XMLHttpRequest, typeof postMessage);\nonUpdate(() => { while (true) {} });` },
    { id: "b", name: "Ball", code: `onUpdate(() => self.turn(1));` },
    { id: "c", name: "Broken", code: `let x = ;` },
    { id: "d", name: "Wrong", code: `const y = 1;\nnothing();` },
  ]);
  assert.match(String(first.find((c) => c[1] === "c")?.[2]), /SyntaxError/);
  const one = sandbox.tick(tick() as never);
  assert.match(String(one[0][2]), /endless loop/);
  assert.equal(one[0][1], "a");
  const two = sandbox.tick(tick() as never);
  assert.ok(two.some((c) => c[0] === "turn" && c[1] === "b"), "the other script goes on");
  const log = [...one, ...two].find((c) => c[0] === "log");
  assert.equal(log?.[2], Array(7).fill("undefined").join(" "));
  assert.ok([...one, ...two].some((c) => c[0] === "error" && c[1] === "d"));
  sandbox.dispose();
});

test("a door that swings away: it turns from whoever comes, and lets them through", async () => {
  const door = (from: number) =>
    scene([{ op: "add", object: { id: "d", kind: "box", position: [0, 0, 0], size: [1.2, 2.1, 0.06], behaviours: [{ type: "door", style: "swing away" }] } }], { start: [0, 0, from], heading: from > 0 ? 0 : 180 });
  for (const from of [4, -4]) {
    const { sim, nodes, go } = await play(door(from));
    go(0.8, { forward: 1 });
    go(0.6);
    assert.ok(nodes.get("d")!.position.z * from < 0, `opens away from ${from}`);
    go(1.5, { forward: 1 });
    assert.ok(sim.feet.z * from < 0, `walked through to ${sim.feet.z}`);
  }
});

test("a door in a wall that runs north-south turns around its own edge", async () => {
  const { nodes, go } = await play(scene([{ op: "add", object: { id: "d", kind: "box", position: [0, 0, 0], size: [0.06, 2.1, 1.2], behaviours: [{ type: "door", style: "swing away" }] } }], { start: [1.5, 0, 0] }));
  go(1.5);
  const p = nodes.get("d")!.position;
  assert.ok(p.x < -0.5 && p.z < -0.5, `${p.x} ${p.z}`);
});

test("sitting down and getting up; a lamp goes off and on", async () => {
  const s = scene(
    [
      { op: "add", object: { id: "c", kind: "box", position: [0, 0, -1], size: [0.5, 0.45, 0.5], behaviours: [{ type: "seat" }] } },
      { op: "add", object: { id: "l", kind: "box", position: [6, 0, 0], size: [0.3, 1, 0.3], behaviours: [{ type: "switch" }] } },
    ],
    { start: [0, 0, 0] },
  );
  const { sim, nodes, go } = await play(s);
  const lamp = new THREE.PointLight("#ffffff", 7);
  nodes.get("l")!.add(lamp);
  go(0.2);
  assert.equal(sim.hud.prompt, "Sit down");
  go(0.1, { interact: true });
  assert.equal(sim.hud.prompt, "Stand up");
  close(sim.feet.z, -1, 0.01);
  go(0.1, { forward: 1 });
  assert.ok(sim.feet.z > -0.6, "walking gets up");
  sim.teleport(new THREE.Vector3(5, 0, 0));
  go(0.2);
  assert.equal(sim.hud.prompt, "Switch off");
  go(0.1, { interact: true });
  assert.equal(lamp.intensity, 0);
  go(0.1, { interact: true });
  assert.equal(lamp.intensity, 7);
});

test("a lamp can't be switched through a wall", async () => {
  const lamp = { op: "add", object: { id: "l", kind: "box", position: [0, 0, -1], size: [0.3, 1, 0.3], behaviours: [{ type: "switch" }] } };
  const open = await play(scene([lamp]));
  open.go(0.1);
  assert.equal(open.sim.hud.prompt, "Switch off");
  const shut = await play(scene([lamp, { op: "add", object: { name: "wall", kind: "box", position: [0, 0, -0.6], size: [4, 3, 0.1] } }]));
  shut.go(0.1);
  assert.equal(shut.sim.hud.prompt, "");
});

test("water isn't a block: the player walks into it, slower", async () => {
  const { sim, go } = await play(scene([{ op: "add", object: { name: "pool", kind: "box", position: [0, 0, -10], size: [6, 0.38, 19], material: "water", color: "#3f8fbf", solid: false } }], { speed: 4 }));
  go(2, { forward: 1 });
  close(sim.feet.y, 0, 0.06);
  assert.ok(sim.feet.z < -3 && sim.feet.z > -5.5, `waded to ${sim.feet.z}`);
});
