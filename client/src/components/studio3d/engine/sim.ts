import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { surfaceOf } from "@backend/lib/studio3d/looks";
import { sceneBox } from "@backend/lib/studio3d/scene-math";
import { TOUCH_BEHAVIOURS, type AnimationComponent, type Axis, type Behaviour, type BehaviourType, type Scene, type SceneObject, type Vec3 } from "@backend/lib/studio3d/scene-types";
import type { Nav } from "./nav";
import type { ScriptHost } from "./script-host";
import type { Command, Tick } from "./script-api";
import { rad, shapeGeometry, toEuler } from "./shapes";

/**
 * 3D Studio · the game: physics (Rapier), the player, ready-made behaviours, animations and what scripts ask for. It
 * moves the drawn objects directly, and knows nothing about React or the page, so it also runs in tests.
 */

export type Phase = "playing" | "won" | "lost";
export interface Hud {
  phase: Phase;
  /** the text of a win or a loss */
  ending: string;
  score: number;
  lives: number;
  /** seconds since the start */
  time: number;
  message: string;
  /** what pressing E would do */
  prompt: string;
  /** mistakes in scripts and what they log, newest last */
  log: { id: string; text: string; error: boolean }[];
}

/** What the player does now, whatever it comes from (keys, a touch screen). */
export interface Input {
  forward: number;
  side: number;
  run: boolean;
  jump: boolean;
  /** radians turned since the last frame */
  yaw: number;
  pitch: number;
  events: (["down", string] | ["up", string])[];
  interact: boolean;
}
export const noInput = (): Input => ({ forward: 0, side: 0, run: false, jump: false, yaw: 0, pitch: 0, events: [], interact: false });

interface Thing {
  id: string;
  name: string;
  o: SceneObject;
  node: THREE.Object3D;
  /** where it is without behaviours and animation, relative to its parent */
  p: THREE.Vector3;
  q: THREE.Quaternion;
  s: THREE.Vector3;
  body: RAPIER.RigidBody | null;
  colliders: RAPIER.Collider[];
  dynamic: boolean;
  /** it, or something it is in, can move by itself */
  moves: boolean;
  /** seconds, for its behaviours */
  t: number;
  open: number;
  shut: number;
  anim: { on: boolean; t: number };
  walk: { to: Vec3; speed: number } | null;
  path: Vec3[] | null;
  pathIn: number;
  touching: boolean;
  near: boolean;
  /** a door that swings away: which way this time */
  side: number;
  /** a lamp or screen that can be switched: whether it is on */
  lit: boolean;
  gone: boolean;
  hidden: boolean;
  /** the last place scripts were told */
  told: THREE.Vector3;
}

const MOVING: readonly BehaviourType[] = ["spin", "hover", "patrol", "door", "chase"];
const RADIUS = 0.3;
const HALF = 0.55;
/** the capsule's centre above the feet */
const CENTRE = RADIUS + HALF;
export const EYE = 1.62;
const STEP = 1 / 60;
const NO_TURN = { x: 0, y: 0, z: 0, w: 1 };
const AXES: Record<Axis, THREE.Vector3> = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };

/** Rapier answers with plain objects, three.js needs its own */
const quat = (r: { x: number; y: number; z: number; w: number }) => new THREE.Quaternion(r.x, r.y, r.z, r.w);
const numOf = (b: Behaviour, k: string) => Number(b.params[k]) || 0;

/** An animation's place in its keys after `t` seconds. */
export function animTime(a: Pick<AnimationComponent, "duration" | "repeat">, t: number): number {
  if (a.repeat === "once") return Math.min(t, a.duration);
  if (a.repeat === "loop") return t % a.duration;
  const u = t % (a.duration * 2);
  return u > a.duration ? a.duration * 2 - u : u;
}

/** Put a node where its animation has it at `t`; what no key sets stays as given. */
export function pose(a: AnimationComponent, t: number, out: { p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3 }) {
  const at = <K extends "position" | "rotation" | "scale">(k: K): [Vec3, Vec3, number] | null => {
    const keys = a.keys.filter((x) => x[k]);
    if (!keys.length) return null;
    const next = keys.findIndex((x) => x.t > t);
    if (next === 0) return [keys[0][k]!, keys[0][k]!, 0];
    if (next < 0) return [keys.at(-1)![k]!, keys.at(-1)![k]!, 0];
    const [from, to] = [keys[next - 1], keys[next]];
    const u = (t - from.t) / Math.max(1e-6, to.t - from.t);
    return [from[k]!, to[k]!, u * u * (3 - 2 * u)];
  };
  const p = at("position");
  if (p) out.p.fromArray(p[0]).lerp(new THREE.Vector3(...p[1]), p[2]);
  const r = at("rotation");
  if (r) out.q.setFromEuler(toEuler(r[0])).slerp(new THREE.Quaternion().setFromEuler(toEuler(r[1])), r[2]);
  const s = at("scale");
  if (s) out.s.fromArray(s[0]).lerp(new THREE.Vector3(...s[1]), s[2]);
}

/** the meshes that are an object's own, not those of objects in it */
export function ownMeshes(node: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  const walk = (n: THREE.Object3D) => {
    if ((n as THREE.Mesh).isMesh) out.push(n as THREE.Mesh);
    for (const c of n.children) if (!c.userData.id && !c.userData.marker && !c.userData.helper) walk(c);
  };
  walk(node);
  return out;
}

export interface SimHooks {
  onSound?: (id: string, on: boolean) => void;
}

/** loaded once: a second load while the first is under way would replace the memory of a game already made */
let loaded: Promise<void> | undefined;

export class Sim {
  readonly hud: Hud;
  /** goes up whenever the hud changes */
  hudVersion = 0;
  yaw: number;
  pitch = 0;
  /** the player's feet */
  readonly feet = new THREE.Vector3();
  scripts: ScriptHost | null = null;
  nav: Nav | null = null;
  private readonly world: RAPIER.World;
  private readonly events = new RAPIER.EventQueue(true);
  private readonly things = new Map<string, Thing>();
  private readonly byCollider = new Map<number, Thing>();
  private readonly start: THREE.Vector3;
  private readonly playerBody: RAPIER.RigidBody | null = null;
  private readonly playerCollider: RAPIER.Collider | null = null;
  private readonly mover: RAPIER.KinematicCharacterController | null = null;
  private readonly reach = new RAPIER.Capsule(HALF, RADIUS + 0.08);
  private readonly velocity = new THREE.Vector3();
  private readonly hasScript: Set<string>;
  private speed: number;
  /** what the player sits on, and where they stood before */
  private seated: { t: Thing; from: THREE.Vector3 } | null = null;
  private readonly waters: Thing[];
  private grounded = false;
  private safeUntil = 0;
  private messageUntil = 0;
  private waiting = false;
  private due = 0;
  private gone: string[] = [];
  private news: Tick["events"] = [];
  private readonly toldPlayer = new THREE.Vector3(Infinity, 0, 0);
  private disposed = false;

  static async create(scene: Scene, nodes: Map<string, THREE.Object3D>, hooks: SimHooks = {}): Promise<Sim> {
    await (loaded ??= RAPIER.init());
    return new Sim(scene, nodes, hooks);
  }

  private constructor(
    private readonly scene: Scene,
    nodes: Map<string, THREE.Object3D>,
    private readonly hooks: SimHooks,
  ) {
    const g = scene.game;
    this.hud = { phase: "playing", ending: "", score: 0, lives: g.lives, time: 0, message: "", prompt: "", log: [] };
    this.speed = g.speed;
    this.yaw = rad(g.heading);
    this.hasScript = new Set(scene.objects.filter((o) => o.components.script?.enabled && o.components.script.code.trim()).map((o) => o.id));
    this.world = new RAPIER.World({ x: 0, y: -g.gravity, z: 0 });
    const half = scene.environment.groundSize / 2;
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(half, 0.5, half).setTranslation(0, -0.5, 0).setFriction(0.8));

    const parents = new Map(scene.objects.map((o) => [o.id, o.parent]));
    const byId = new Map(scene.objects.map((o) => [o.id, o]));
    const self = (o: SceneObject) => !!o.components.behaviours?.some((b) => MOVING.includes(b.type)) || !!o.components.animation?.keys.length || o.components.body?.type === "kinematic";
    const upward = (id: string, is: (o: SceneObject) => boolean): SceneObject | null => {
      for (let at: string | null | undefined = id, n = 0; at && n < 50; at = parents.get(at), n++) if (is(byId.get(at)!)) return byId.get(at)!;
      return null;
    };
    const shown = (id: string) => !upward(id, (o) => !o.visible);
    for (const o of scene.objects) {
      const node = nodes.get(o.id);
      if (!node) continue;
      node.updateWorldMatrix(true, false);
      this.things.set(o.id, this.thing(o, node, !!upward(o.id, self), shown(o.id)));
    }
    // bodies first, then shapes: a shape inside a dynamic object belongs to that object's body
    for (const t of this.things.values()) if (t.o.components.body?.type === "dynamic" && !t.hidden) this.makeBody(t);
    for (const t of this.things.values()) {
      if (t.hidden) continue;
      const carrier = upward(t.id, (o) => o.components.body?.type === "dynamic");
      this.makeColliders(t, carrier ? this.things.get(carrier.id)! : null);
    }
    for (const t of this.things.values()) this.makeJoint(t);
    this.waters = [...this.things.values()].filter((t) => {
      const { mesh, material: m, collider } = t.o.components;
      return !t.hidden && !collider && mesh && mesh.shape !== "model" && m && !m.map && surfaceOf(m.preset, t.name, m.color, mesh.shape) === "water";
    });
    for (const t of this.things.values()) if (t.o.components.behaviours?.some((b) => b.type === "switch" && b.params.starts === "off")) this.light(t, false);

    // where the player starts: as set, or a few metres south of everything
    const box = sceneBox(scene.objects);
    const lim = half - 1;
    this.start = g.start
      ? new THREE.Vector3(...g.start)
      : box
        ? new THREE.Vector3(THREE.MathUtils.clamp((box.min[0] + box.max[0]) / 2, -lim, lim), 0, THREE.MathUtils.clamp(box.max[2] + 6, -lim, lim))
        : new THREE.Vector3(0, 0, 6);
    this.feet.copy(this.start);
    if (g.player !== "orbit") {
      this.playerBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(this.start.x, this.start.y + CENTRE + 0.02, this.start.z));
      this.playerCollider = this.world.createCollider(RAPIER.ColliderDesc.capsule(HALF, RADIUS), this.playerBody);
      const m = this.world.createCharacterController(0.02);
      m.enableAutostep(0.4, 0.15, true);
      m.enableSnapToGround(0.3);
      m.setMaxSlopeClimbAngle(rad(50));
      m.setMinSlopeSlideAngle(rad(55));
      m.setApplyImpulsesToDynamicBodies(true);
      m.setCharacterMass(70);
      this.mover = m;
    }
    // so that the first questions about what touches what have an answer
    this.world.timestep = 1e-4;
    this.world.step();
  }

  private thing(o: SceneObject, node: THREE.Object3D, moves: boolean, shown: boolean): Thing {
    return {
      id: o.id,
      name: o.name,
      o,
      node,
      p: node.position.clone(),
      q: node.quaternion.clone(),
      s: node.scale.clone(),
      body: null,
      colliders: [],
      dynamic: o.components.body?.type === "dynamic",
      moves,
      t: 0,
      open: 0,
      shut: 0,
      anim: { on: o.components.animation?.autoplay ?? false, t: 0 },
      walk: null,
      path: null,
      pathIn: 0,
      touching: false,
      near: false,
      side: 1,
      lit: true,
      gone: false,
      hidden: !shown,
      told: node.getWorldPosition(new THREE.Vector3()),
    };
  }

  // ───────────── building the physics ─────────────

  private makeBody(t: Thing) {
    const pos = t.node.getWorldPosition(new THREE.Vector3());
    const rot = t.node.getWorldQuaternion(new THREE.Quaternion());
    const b = t.o.components.body;
    const desc = t.dynamic ? RAPIER.RigidBodyDesc.dynamic().setCcdEnabled(true).setAngularDamping(0.3).setLinearDamping(0.05) : t.moves ? RAPIER.RigidBodyDesc.kinematicPositionBased() : RAPIER.RigidBodyDesc.fixed();
    t.body = this.world.createRigidBody(desc.setTranslation(pos.x, pos.y, pos.z).setRotation(rot));
    if (t.dynamic && b?.upright) t.body.setEnabledRotations(false, true, false, true);
  }

  private makeColliders(t: Thing, carrier: Thing | null) {
    const c = t.o.components;
    const touches = !!c.behaviours?.some((b) => TOUCH_BEHAVIOURS.includes(b.type));
    const scripted = this.hasScript.has(t.id);
    if (!c.mesh || !(c.collider || c.trigger || touches || scripted || (t.dynamic && t === carrier))) return;
    const shape = this.shapeOf(t, !!carrier);
    if (!shape) return;
    if (!carrier && !t.body) this.makeBody(t);
    const body = (carrier ?? t).body!;
    if (carrier && carrier !== t) {
      // inside a dynamic object: placed relative to it
      const to = new THREE.Matrix4().compose(carrier.node.getWorldPosition(new THREE.Vector3()), carrier.node.getWorldQuaternion(new THREE.Quaternion()), new THREE.Vector3(1, 1, 1)).invert();
      const rel = to.multiply(new THREE.Matrix4().compose(t.node.getWorldPosition(new THREE.Vector3()), t.node.getWorldQuaternion(new THREE.Quaternion()), new THREE.Vector3(1, 1, 1)));
      const [p, q] = [new THREE.Vector3(), new THREE.Quaternion()];
      rel.decompose(p, q, new THREE.Vector3());
      const off = new THREE.Vector3(shape.at[0], shape.at[1], shape.at[2]).applyQuaternion(q).add(p);
      shape.desc.setTranslation(off.x, off.y, off.z).setRotation(q);
    } else shape.desc.setTranslation(...shape.at);
    const b = (carrier ?? t).o.components.body;
    const solid = !!c.collider || (t.dynamic && !c.trigger);
    shape.desc
      .setSensor(!solid)
      .setFriction(b?.friction ?? 0.7)
      .setRestitution(b?.bounce ?? 0);
    if (carrier) shape.desc.setMass(t === carrier ? (b?.mass ?? 1) : 0.01);
    if (scripted) shape.desc.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS).setActiveCollisionTypes(RAPIER.ActiveCollisionTypes.ALL);
    const made = this.world.createCollider(shape.desc, body);
    t.colliders.push(made);
    this.byCollider.set(made.handle, t);
  }

  /** the collision shape of an object, and where its middle is from the object's base */
  private shapeOf(t: Thing, moving: boolean): { desc: RAPIER.ColliderDesc; at: Vec3 } | null {
    const mesh = t.o.components.mesh!;
    const s = t.node.getWorldScale(new THREE.Vector3());
    const [w, h, d] = [mesh.size[0] * s.x, mesh.size[1] * s.y, mesh.size[2] * s.z].map((v) => Math.max(0.01, Math.abs(v)));
    const middle: Vec3 = [0, h / 2, 0];
    const box = () => ({ desc: RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2), at: middle });
    const round = Math.abs(w - d) < 0.01 * w;
    switch (mesh.shape) {
      case "box":
      case "plane":
        return box();
      case "tree":
      case "pine":
        return { desc: RAPIER.ColliderDesc.cuboid(Math.max(w * 0.05, 0.1), h / 2, Math.max(d * 0.05, 0.1)), at: middle };
      case "sphere":
        if (round && Math.abs(w - h) < 0.01 * w) return { desc: RAPIER.ColliderDesc.ball(w / 2), at: middle };
        break;
      case "cylinder":
        if (round) return { desc: RAPIER.ColliderDesc.cylinder(h / 2, w / 2), at: middle };
        break;
      case "cone":
        if (round) return { desc: RAPIER.ColliderDesc.cone(h / 2, w / 2), at: middle };
        break;
    }
    // anything else by its real surface: what falls gets the hull around it, the rest exactly its triangles
    const points: number[] = [];
    const index: number[] = [];
    const v = new THREE.Vector3();
    const add = (g: THREE.BufferGeometry, at: THREE.Matrix4) => {
      const p = g.getAttribute("position");
      const from = points.length / 3;
      for (let i = 0; i < p.count; i++) points.push(...v.fromBufferAttribute(p, i).applyMatrix4(at).toArray());
      if (g.index) for (let i = 0; i < g.index.count; i++) index.push(from + g.index.getX(i));
      else for (let i = 0; i < p.count; i++) index.push(from + i);
    };
    if (mesh.shape === "model" || mesh.shape === "csg") {
      const own = ownMeshes(t.node);
      if (own.reduce((n, m) => n + (m.geometry.index?.count ?? m.geometry.getAttribute("position").count), 0) > 600_000) return box();
      const to = new THREE.Matrix4().compose(t.node.getWorldPosition(new THREE.Vector3()), t.node.getWorldQuaternion(new THREE.Quaternion()), new THREE.Vector3(1, 1, 1)).invert();
      for (const m of own) {
        m.updateWorldMatrix(true, false);
        add(m.geometry, to.clone().multiply(m.matrixWorld));
      }
    } else add(shapeGeometry(mesh.shape), new THREE.Matrix4().makeScale(w, h, d));
    if (points.length < 12) return box();
    const flat = new Float32Array(points);
    const desc = moving || mesh.shape === "ramp" ? RAPIER.ColliderDesc.convexHull(flat) : RAPIER.ColliderDesc.trimesh(flat, new Uint32Array(index));
    return desc ? { desc, at: [0, 0, 0] } : box();
  }

  private makeJoint(t: Thing) {
    const j = t.o.components.joint;
    if (!j || !t.dynamic || !t.body) return;
    const s = t.node.getWorldScale(new THREE.Vector3());
    const own = new THREE.Vector3(...j.anchor).multiply(s);
    const at = own.clone().applyQuaternion(quat(t.body.rotation())).add(t.body.translation() as THREE.Vector3);
    const other = j.to ? this.things.get(j.to) : undefined;
    let to = other?.body && (other.dynamic || other.moves) ? other.body : null;
    let anchor = new THREE.Vector3();
    if (to) {
      const inv = quat(to.rotation()).invert();
      anchor = at.clone().sub(to.translation() as THREE.Vector3).applyQuaternion(inv);
    } else to = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(at.x, at.y, at.z).setRotation(t.body.rotation()));
    const relative = quat(to.rotation()).invert().multiply(quat(t.body.rotation()));
    const data =
      j.type === "ball"
        ? RAPIER.JointData.spherical(anchor, own)
        : j.type === "fixed"
          ? RAPIER.JointData.fixed(anchor, relative, own, NO_TURN)
          : RAPIER.JointData.revolute(anchor, own, AXES[j.axis]);
    this.world.createImpulseJoint(data, to, t.body, true).setContactsEnabled(false);
  }

  // ───────────── one frame ─────────────

  /** Move the game on by `dt` seconds. */
  step(dt: number, input: Input) {
    if (this.disposed || dt <= 0) return;
    this.yaw += input.yaw;
    this.pitch = THREE.MathUtils.clamp(this.pitch + input.pitch, -1.5, 1.5);
    if (this.hud.phase !== "playing") return;
    this.hud.time += dt;
    this.news.push(...input.events);
    const n = Math.min(6, Math.max(1, Math.ceil(dt / STEP - 0.01)));
    const h = Math.min(dt / n, 1 / 20);
    for (let i = 0; i < n; i++) {
      for (const t of this.things.values()) if (!t.gone && !t.dynamic) this.move(t, h);
      this.syncKinematic();
      this.movePlayer(h, input, i === 0);
      this.world.timestep = h;
      this.world.step(this.events);
      this.events.drainCollisionEvents((a, b, on) => {
        if (on) this.touched(a, b);
      });
      this.followDynamic();
      this.touches();
      if ((this.hud.phase as Phase) !== "playing") return;
    }
    this.around(input.interact);
    const { timeLimit } = this.scene.game;
    if (timeLimit && this.hud.time >= timeLimit) this.end("lost", "Time's up");
    if (this.hud.message && this.hud.time > this.messageUntil) this.set({ message: "" });
  }

  private set(change: Partial<Hud>) {
    Object.assign(this.hud, change);
    this.hudVersion++;
  }
  private end(phase: Phase, ending: string) {
    if (this.hud.phase === "playing") this.set({ phase, ending, prompt: "", message: "" });
  }
  private say(message: string, seconds: number) {
    this.messageUntil = this.hud.time + Math.max(0.5, seconds);
    if (this.hud.message !== message) this.set({ message });
  }
  private score(points: number) {
    this.set({ score: this.hud.score + points });
    const target = this.scene.game.targetScore;
    if (target && this.hud.score >= target) this.end("won", "You won!");
  }
  private hurt() {
    if (this.hud.time < this.safeUntil || this.hud.phase !== "playing") return;
    this.safeUntil = this.hud.time + 1.5;
    this.set({ lives: this.hud.lives - 1 });
    if (this.hud.lives <= 0) this.end("lost", "Game over");
    else this.teleport(this.start);
  }
  teleport(to: THREE.Vector3) {
    this.seated = null;
    this.feet.copy(to);
    this.velocity.set(0, 0, 0);
    this.playerBody?.setTranslation({ x: to.x, y: to.y + CENTRE + 0.02, z: to.z }, true);
  }

  /** behaviours and animation: where the object is now, relative to its parent */
  private move(t: Thing, h: number) {
    const { behaviours, animation } = t.o.components;
    if (!behaviours && !animation && !t.walk) return;
    t.t += h;
    if (t.walk) this.walkTo(t, new THREE.Vector3(...t.walk.to), t.walk.speed, h, 0.15);
    for (const b of behaviours ?? []) if (b.type === "chase") this.chase(t, b, h);
    const out = { p: t.p.clone(), q: t.q.clone(), s: t.s.clone() };
    if (animation?.keys.length) {
      if (t.anim.on) t.anim.t += h;
      if (t.anim.on || t.anim.t > 0) pose(animation, animTime(animation, t.anim.t), out);
    }
    for (const b of behaviours ?? []) {
      if (b.type === "spin") out.q.multiply(new THREE.Quaternion().setFromAxisAngle(AXES[b.params.axis as Axis], rad(numOf(b, "speed") * t.t)));
      else if (b.type === "hover") out.p.y += ((1 - Math.cos((t.t / numOf(b, "seconds")) * Math.PI * 2)) / 2) * numOf(b, "height");
      else if (b.type === "patrol") {
        const k = (1 - Math.cos((t.t / numOf(b, "seconds")) * Math.PI)) / 2;
        out.p.addScaledVector(new THREE.Vector3(...(b.params.by as Vec3)), k);
      } else if (b.type === "door") {
        const want = t.shut > 0 ? 1 : 0;
        t.shut = Math.max(0, t.shut - h);
        const d = h / numOf(b, "seconds");
        t.open = THREE.MathUtils.clamp(t.open + Math.sign(want - t.open) * Math.min(d, Math.abs(want - t.open)), 0, 1);
        const k = t.open * t.open * (3 - 2 * t.open);
        const [wide, tall, deep] = t.o.components.mesh?.size ?? [1, 2, 0.1];
        // a door in a wall that runs north-south is wide along z
        const along = deep * t.s.z > wide * t.s.x ? new THREE.Vector3(0, 0, deep * t.s.z) : new THREE.Vector3(wide * t.s.x, 0, 0);
        if (b.params.style === "swing" || b.params.style === "swing away") {
          // around its left edge
          const edge = along.clone().multiplyScalar(-0.5);
          const angle = b.params.style === "swing" ? numOf(b, "angle") : Math.abs(numOf(b, "angle")) * t.side;
          const turn = new THREE.Quaternion().setFromAxisAngle(AXES.y, rad(angle * k));
          out.p.add(edge.clone().sub(edge.clone().applyQuaternion(turn)).applyQuaternion(out.q));
          out.q.multiply(turn);
        } else out.p.add((b.params.style === "slide" ? along.multiplyScalar(0.95 * k) : new THREE.Vector3(0, tall * 0.95 * t.s.y * k, 0)).applyQuaternion(out.q));
      }
    }
    t.node.position.copy(out.p);
    t.node.quaternion.copy(out.q);
    t.node.scale.copy(out.s);
  }

  private chase(t: Thing, b: Behaviour, h: number) {
    if (!this.playerBody) return;
    const at = t.node.getWorldPosition(new THREE.Vector3());
    if (at.distanceTo(this.feet) > numOf(b, "range")) return void (t.path = null);
    const [w, , d] = t.o.components.mesh?.size ?? [1, 1, 1];
    this.walkTo(t, this.feet, numOf(b, "speed"), h, RADIUS + (Math.max(w, d) / 2) * 0.9);
  }

  /** one step on the way to a place (in the world), around walls when a way is known */
  private walkTo(t: Thing, to: THREE.Vector3, speed: number, h: number, near: number) {
    const at = t.node.parent!.localToWorld(t.p.clone());
    const flat = Math.hypot(to.x - at.x, to.z - at.z);
    if (flat < near) {
      if (t.walk) t.walk = null;
      return;
    }
    t.pathIn -= h;
    if (t.pathIn <= 0) {
      t.pathIn = 0.35;
      t.path = this.nav?.path(at.toArray() as Vec3, to.toArray() as Vec3)?.slice(1) ?? null;
    }
    while (t.path?.length && Math.hypot(t.path[0][0] - at.x, t.path[0][2] - at.z) < 0.1) t.path.shift();
    // without a map of the ground it walks straight on
    const next = t.path?.length ? new THREE.Vector3(...t.path[0]) : this.nav ? null : to;
    if (!next) return;
    const way = new THREE.Vector3(next.x - at.x, 0, next.z - at.z);
    const left = way.length();
    const go = Math.min(left, speed * h);
    if (left < 1e-4) return;
    at.addScaledVector(way.normalize(), go);
    if (t.path) at.y += (next.y - at.y) * Math.min(1, go / left);
    t.p.copy(t.node.parent!.worldToLocal(at));
    // facing where it goes (-z is its front)
    const facing = new THREE.Quaternion().setFromAxisAngle(AXES.y, Math.atan2(-way.x, -way.z));
    t.q.slerp(facing, Math.min(1, h * 8));
  }

  private syncKinematic() {
    for (const t of this.things.values()) {
      if (!t.moves || !t.body || t.dynamic || t.gone) continue;
      t.node.updateWorldMatrix(true, false);
      const [p, q] = [new THREE.Vector3(), new THREE.Quaternion()];
      t.node.matrixWorld.decompose(p, q, new THREE.Vector3());
      t.body.setNextKinematicTranslation(p);
      t.body.setNextKinematicRotation(q);
    }
  }

  private followDynamic() {
    for (const t of this.things.values()) {
      if (!t.dynamic || !t.body || t.gone || t.body.isSleeping()) continue;
      const parent = t.node.parent!;
      parent.updateWorldMatrix(true, false);
      const p = t.body.translation();
      t.node.position.copy(parent.worldToLocal(new THREE.Vector3(p.x, p.y, p.z)));
      t.node.quaternion.copy(parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(quat(t.body.rotation())));
      // fell off the world
      if (p.y < -60) this.remove(t);
    }
  }

  private movePlayer(h: number, input: Input, first: boolean) {
    const { playerBody: body, playerCollider: collider, mover } = this;
    if (!body || !collider || !mover) return;
    const { jump, gravity } = this.scene.game;
    if (this.seated) {
      if (!this.seated.t.gone && !input.forward && !input.side && !input.jump) return;
      this.stand();
    }
    const way = new THREE.Vector3(input.side, 0, -input.forward);
    if (way.lengthSq() > 1) way.normalize();
    way.applyAxisAngle(AXES.y, this.yaw).multiplyScalar(this.speed * (input.run ? 2 : 1) * (this.wading() ? 0.45 : 1));
    // quick to start and stop on the ground, little control in the air
    const grip = 1 - Math.exp(-h * (this.grounded ? 14 : 3));
    this.velocity.x += (way.x - this.velocity.x) * grip;
    this.velocity.z += (way.z - this.velocity.z) * grip;
    if (this.grounded && this.velocity.y <= 0) this.velocity.y = input.jump && first ? jump : -0.5;
    this.velocity.y -= gravity * h;

    const step = this.velocity.clone().multiplyScalar(h);
    // standing on something that moves: it carries the player along
    if (this.grounded) {
      const c = body.translation();
      const hit = this.world.castRay(new RAPIER.Ray(c, { x: 0, y: -1, z: 0 }), CENTRE + 0.25, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, collider);
      const on = hit?.collider.parent();
      if (on?.isKinematic()) {
        const [was, now] = [on.translation(), on.nextTranslation()];
        const [r0, r1] = [quat(on.rotation()), quat(on.nextRotation())];
        const from = new THREE.Vector3(c.x - was.x, c.y - was.y, c.z - was.z);
        const turned = from.clone().applyQuaternion(r0.invert()).applyQuaternion(r1);
        step.x += now.x - was.x + turned.x - from.x;
        // its surface decides the height, not gravity (which would push the player into it a little every step)
        const rise = now.y - was.y;
        step.y = this.velocity.y > 0 ? step.y + rise : rise + (CENTRE + 0.02 - hit!.timeOfImpact);
        step.z += now.z - was.z + turned.z - from.z;
      }
    }
    mover.computeColliderMovement(collider, step, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
    const go = mover.computedMovement();
    this.grounded = mover.computedGrounded() && this.velocity.y <= 0.01;
    // the head hit something
    if (this.velocity.y > 0 && go.y < step.y * 0.5) this.velocity.y = 0;
    const p = body.translation();
    const to = { x: p.x + go.x, y: p.y + go.y, z: p.z + go.z };
    body.setNextKinematicTranslation(to);
    this.feet.set(to.x, to.y - CENTRE, to.z);
    if (this.feet.y < -25) {
      this.safeUntil = 0;
      this.hurt();
    }
  }

  // ───────────── touching ─────────────

  private touched(a: number, b: number) {
    const [x, y] = [this.byCollider.get(a), this.byCollider.get(b)];
    if (!x || !y || x === y || x.gone || y.gone) return;
    if (this.hasScript.has(x.id)) this.news.push(["touch", x.id, y.id, y.name]);
    if (this.hasScript.has(y.id)) this.news.push(["touch", y.id, x.id, x.name]);
  }

  /** what the player touches now */
  private touches() {
    if (!this.playerBody) return;
    const centre = { x: this.feet.x, y: this.feet.y + CENTRE, z: this.feet.z };
    for (const t of [...this.things.values()]) {
      if (t.gone || t.hidden || !t.colliders.length) continue;
      const kinds = t.o.components.behaviours?.filter((b) => TOUCH_BEHAVIOURS.includes(b.type));
      const scripted = this.hasScript.has(t.id);
      if (!kinds?.length && !scripted) continue;
      const now = t.colliders.some((c) => c.intersectsShape(this.reach, centre, NO_TURN));
      const enters = now && !t.touching;
      t.touching = now;
      if (enters && scripted) this.news.push(["touch", t.id, "player", "player"]);
      for (const b of now ? (kinds ?? []) : []) {
        if (b.type === "hazard" || (b.type === "chase" && b.params.touch === "lose a life")) this.hurt();
        if (!enters) continue;
        if (b.type === "collect") {
          this.remove(t);
          this.score(numOf(b, "points"));
        } else if (b.type === "goal") {
          const needs = numOf(b, "needs");
          if (this.hud.score >= needs) this.end("won", String(b.params.text));
          else this.say(`You need ${needs - this.hud.score} more points`, 3);
        } else if (b.type === "teleport") this.teleport(new THREE.Vector3(...(b.params.to as Vec3)));
        else if (b.type === "jumppad") {
          this.velocity.y = numOf(b, "speed");
          this.grounded = false;
        }
      }
    }
  }

  /** whether the player stands in water */
  private wading(): boolean {
    const at = new THREE.Vector3();
    return this.waters.some((t) => {
      if (t.gone) return false;
      t.node.worldToLocal(at.set(this.feet.x, this.feet.y + 0.1, this.feet.z));
      const [w, h, d] = t.o.components.mesh!.size;
      return Math.abs(at.x) < w / 2 && Math.abs(at.z) < d / 2 && at.y > -0.2 && at.y < h;
    });
  }

  /** whether nothing solid (a wall) is between the player's eyes and an object */
  private sees(t: Thing): boolean {
    const eye = this.feet.clone().setY(this.feet.y + EYE);
    const to = t.node.getWorldPosition(new THREE.Vector3());
    to.y += (t.o.components.mesh?.size[1] ?? 0) / 2;
    const way = to.sub(eye);
    const far = way.length();
    const hit = far > 0.01 && this.world.castRay(new RAPIER.Ray(eye, way.divideScalar(far)), far, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, this.playerCollider ?? undefined, undefined, (c) => this.byCollider.get(c.handle) !== t);
    if (!hit) return true;
    // what is close around it (the table a lamp stands on) doesn't hide it
    return far - hit.timeOfImpact < 0.5 && !/\bwall\b/i.test(this.byCollider.get(hit.collider.handle)?.name ?? "");
  }

  private sit(t: Thing, height: number) {
    this.seated = { t, from: this.feet.clone() };
    this.velocity.set(0, 0, 0);
    // the eyes are about 0.75 m above a seat; a seat's front is its +z side
    const at = t.node.getWorldPosition(new THREE.Vector3());
    this.feet.set(at.x, at.y + height + 0.75 - EYE, at.z);
    const front = new THREE.Vector3(0, 0, 1).applyQuaternion(t.node.getWorldQuaternion(new THREE.Quaternion()));
    this.yaw = Math.atan2(-front.x, -front.z);
    this.pitch = 0;
  }
  private stand() {
    if (this.seated) this.feet.copy(this.seated.from);
    this.seated = null;
  }

  /** switch what an object lights: its own light and those in it, and the glow of its surface */
  private light(t: Thing, on: boolean) {
    t.lit = on;
    t.node.traverse((n) => {
      const l = n as THREE.Light;
      if (!l.isLight) return;
      // the light stays in the scene at no strength: taking it out would rebuild every material
      l.userData.full ??= l.intensity;
      l.intensity = on ? (l.userData.full as number) : 0;
    });
    const { mesh, material } = t.o.components;
    if (!mesh || mesh.shape === "model") return;
    for (const n of ownMeshes(t.node)) {
      const m = n.material as THREE.MeshStandardMaterial;
      if (!m.emissive) continue;
      if (material?.preset === "emissive") {
        m.userData.full ??= m.emissiveIntensity;
        m.emissiveIntensity = on ? (m.userData.full as number) : 0;
      } else if (/\btv\b|television|screen|monitor/i.test(t.name)) {
        m.emissive.set(on ? "#7fa6d9" : "#000000");
        m.emissiveIntensity = 0.8;
      }
    }
  }

  /** doors, seats, switches, messages and things to press E at, near the player */
  private around(interact: boolean) {
    if (!this.playerBody) return;
    let best: { t: Thing; far: number; label: string; run: () => void } | null = null;
    const offer = (t: Thing, far: number, label: string, run: () => void) => {
      if (!best || far < best.far) best = { t, far, label, run };
    };
    const at = new THREE.Vector3();
    for (const t of this.things.values()) {
      const { behaviours, mesh, script } = t.o.components;
      if (t.gone || t.hidden || (!behaviours && !script)) continue;
      t.node.getWorldPosition(at);
      const size = mesh?.size ?? [0, 0, 0];
      const far = Math.max(0, Math.hypot(at.x - this.feet.x, at.z - this.feet.z) - Math.max(size[0], size[2]) / 2);
      const level = this.feet.y < at.y + size[1] + 2 && this.feet.y > at.y - 2.5;
      for (const b of behaviours ?? []) {
        if (b.type === "door") {
          const near = level && far < numOf(b, "range");
          if (near && t.open < 0.01) {
            // away from whoever comes: seen from the closed door, which side they are on
            const from = t.node.worldToLocal(this.feet.clone());
            const alongZ = size[2] * t.s.z > size[0] * t.s.x;
            t.side = (alongZ ? from.x < 0 : from.z > 0) ? 1 : -1;
          }
          if (b.params.opens === "near") {
            if (near) t.shut = 0.6;
          } else if (near) offer(t, far, t.open > 0.5 ? "Close" : "Open", () => (t.shut = t.open > 0.5 ? 0 : 1e9));
        } else if (b.type === "seat") {
          if (this.seated?.t !== t && level && far < 0.9 && this.sees(t)) offer(t, far, "Sit down", () => this.sit(t, numOf(b, "height")));
        } else if (b.type === "switch") {
          if (level && far < numOf(b, "range") && this.sees(t)) offer(t, far, t.lit ? "Switch off" : "Switch on", () => this.light(t, !t.lit));
        } else if (b.type === "message") {
          const near = level && far < numOf(b, "range");
          const text = String(b.params.text);
          if (b.params.when === "interact") {
            if (near) offer(t, far, "Read", () => this.say(text, Math.max(3, text.length / 14)));
          } else if (near && !t.near) this.say(text, Math.max(3, text.length / 14));
          t.near = near;
        }
      }
      if (this.hasScript.has(t.id) && /\bonInteract\b/.test(script!.code) && level && far < 2.5) offer(t, far, t.name, () => this.news.push(["interact", t.id]));
    }
    if (this.seated) best = { t: this.seated.t, far: 0, label: "Stand up", run: () => this.stand() };
    const b = best as { label: string; run: () => void } | null;
    if ((b?.label ?? "") !== this.hud.prompt) this.set({ prompt: b?.label ?? "" });
    if (interact) b?.run();
  }

  // ───────────── scripts ─────────────

  /** What the scripts start with. */
  worldForScripts() {
    return [...this.things.values()].map((t) => ({ id: t.id, name: t.name, p: t.told.toArray() }));
  }

  /** Tell the scripts what happened and do what they ask. `wait`: for a recording, every frame is answered in turn. */
  async runScripts(dt: number, wait = false): Promise<void> {
    this.due += dt;
    if (!this.scripts || this.waiting || this.disposed || this.hud.phase !== "playing") return;
    this.waiting = true;
    const moved: Tick["moved"] = [];
    const at = new THREE.Vector3();
    for (const t of this.things.values()) {
      if (t.gone || !(t.moves || t.dynamic)) continue;
      t.node.getWorldPosition(at);
      if (at.distanceToSquared(t.told) < 1e-6) continue;
      t.told.copy(at);
      const v = t.dynamic && t.body ? t.body.linvel() : { x: 0, y: 0, z: 0 };
      moved.push([t.id, at.toArray(), [v.x, v.y, v.z]]);
    }
    if (this.feet.distanceToSquared(this.toldPlayer) > 1e-6) {
      this.toldPlayer.copy(this.feet);
      moved.push(["player", this.feet.toArray(), this.velocity.toArray()]);
    }
    const tick: Tick = { dt: Math.min(this.due, 0.25), time: this.hud.time, score: this.hud.score, moved, gone: this.gone.splice(0), events: this.news.splice(0) };
    this.due = 0;
    const answer = this.scripts.ask(tick).then((c) => {
      this.waiting = false;
      if (!this.disposed) this.obey(c);
    });
    if (wait) await answer;
  }

  log(id: string, text: string, error: boolean) {
    this.set({ log: [...this.hud.log.slice(-99), { id, text, error }] });
  }

  /** Do what scripts ask for. */
  obey(commands: Command[]) {
    for (const [what, id, ...a] of commands) {
      const n = a.map(Number);
      const v = new THREE.Vector3(n[0], n[1], n[2]);
      if (what === "error" || what === "log") this.log(id, String(a[0]), what === "error");
      else if (what === "score") this.score(n[0]);
      else if (what === "say") this.say(String(a[0]), n[1]);
      else if (what === "win") this.end("won", String(a[0]));
      else if (what === "lose") this.end("lost", String(a[0]));
      else if (what === "teleport") this.teleport(v);
      else if (what === "speed") this.speed = THREE.MathUtils.clamp(n[0], 0, 50);
      else if (what === "hurt") this.hurt();
      else if (what === "push" && id === "player") {
        this.velocity.add(v);
        this.grounded = false;
      } else {
        const t = this.things.get(id);
        if (t && !t.gone) this.obeyFor(t, what, a, n, v);
      }
    }
  }

  private obeyFor(t: Thing, what: string, a: (string | number | boolean)[], n: number[], v: THREE.Vector3) {
    const parent = t.node.parent!;
    parent.updateWorldMatrix(true, false);
    const turn = (q: THREE.Quaternion) => {
      if (t.dynamic) t.body?.setRotation(q, true);
      else {
        this.startMoving(t);
        t.q.copy(parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(q));
        t.node.quaternion.copy(t.q);
      }
    };
    switch (what) {
      case "place":
        if (t.dynamic) t.body?.setTranslation(v, true);
        else {
          this.startMoving(t);
          t.p.copy(parent.worldToLocal(v));
          t.node.position.copy(t.p);
        }
        break;
      case "walk":
        if (t.dynamic) break;
        this.startMoving(t);
        t.walk = { to: v.toArray() as Vec3, speed: THREE.MathUtils.clamp(n[3], 0, 50) };
        break;
      case "turn":
        turn(t.node.getWorldQuaternion(new THREE.Quaternion()).premultiply(new THREE.Quaternion().setFromAxisAngle(AXES.y, rad(n[0]))));
        break;
      case "rotate":
        turn(new THREE.Quaternion().setFromEuler(toEuler([n[0], n[1], n[2]])));
        break;
      case "scale":
        t.s.setScalar(THREE.MathUtils.clamp(n[0], 0.001, 100));
        t.node.scale.copy(t.s);
        break;
      case "color":
        if (/^#[0-9a-f]{6}$/i.test(String(a[0])))
          for (const m of ownMeshes(t.node)) {
            const paint = (x: THREE.Material) => {
              // its own copy: the material may be shared with others
              const c = x.userData.painted ? x : x.clone();
              c.userData.painted = true;
              if ("color" in c) (c.color as THREE.Color).set(String(a[0]));
              if ("emissive" in c && (c as THREE.MeshStandardMaterial).emissiveIntensity > 0) (c.emissive as THREE.Color).set(String(a[0]));
              return c;
            };
            m.material = Array.isArray(m.material) ? m.material.map(paint) : paint(m.material);
          }
        break;
      case "show":
        t.node.visible = a[0] === true;
        t.hidden = !t.node.visible;
        // what can't be seen isn't in the way either
        for (const c of t.colliders) c.setEnabled(t.node.visible);
        break;
      case "velocity":
        t.body?.setLinvel(v, true);
        break;
      case "push":
        t.body?.applyImpulse(v, true);
        break;
      case "animate":
        t.anim.on = a[0] === true;
        if (t.anim.on) {
          this.startMoving(t);
          if (t.o.components.animation?.repeat === "once" && t.anim.t >= t.o.components.animation.duration) t.anim.t = 0;
        }
        break;
      case "sound":
        this.hooks.onSound?.(t.id, a[0] === true);
        break;
      case "clone":
        this.copy(t, String(a[0]), new THREE.Vector3(n[1], n[2], n[3]));
        break;
      case "remove":
        this.remove(t);
        break;
    }
  }

  /** a fixed object that a script moves: from now on it (and what is in it) can */
  private startMoving(t: Thing) {
    if (t.moves) return;
    const inside = new Set<string>();
    t.node.traverse((n) => n.userData.id && inside.add(n.userData.id as string));
    for (const id of inside) {
      const x = this.things.get(id);
      if (!x || x.moves) continue;
      x.moves = true;
      if (x.body && !x.dynamic) x.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    }
  }

  private copy(t: Thing, id: string, at: THREE.Vector3) {
    if (this.things.has(id) || this.things.size > 3000) return;
    const node = t.node.clone(true);
    // only the object itself: what is in it would need new ids of its own
    for (const c of [...node.children]) if (c.userData.id) node.remove(c);
    node.userData = { ...node.userData, id };
    node.visible = true;
    t.node.parent!.add(node);
    node.position.copy(t.node.parent!.worldToLocal(at.clone()));
    node.updateWorldMatrix(true, false);
    const made = this.thing({ ...t.o, id, visible: true }, node, true, true);
    made.q.copy(t.q);
    this.things.set(id, made);
    if (made.dynamic) this.makeBody(made);
    this.makeColliders(made, made.dynamic ? made : null);
  }

  private remove(t: Thing) {
    const inside: string[] = [];
    t.node.traverse((n) => n.userData.id && inside.push(n.userData.id as string));
    for (const id of inside.length ? inside : [t.id]) {
      const x = this.things.get(id);
      if (!x || x.gone) continue;
      x.gone = true;
      this.gone.push(id);
      this.hooks.onSound?.(id, false);
      for (const c of x.colliders) this.byCollider.delete(c.handle);
      if (x.body) this.world.removeRigidBody(x.body);
      else for (const c of x.colliders) if (c.isValid()) this.world.removeCollider(c, true);
      x.body = null;
      x.colliders = [];
    }
    t.node.visible = false;
  }

  // ───────────── for the view ─────────────

  /** whether something here walks by itself, so a map of the ground is worth making */
  get needsNav(): boolean {
    return this.scene.objects.some((o) => o.components.behaviours?.some((b) => b.type === "chase") || (this.hasScript.has(o.id) && /\bmoveTo\b/.test(o.components.script!.code)));
  }
  /** the solid things that stay where they are */
  standing(): THREE.Mesh[] {
    return [...this.things.values()].filter((t) => !t.moves && !t.dynamic && !t.hidden && t.o.components.collider).flatMap((t) => ownMeshes(t.node));
  }
  scriptSources() {
    return this.scene.objects.filter((o) => this.hasScript.has(o.id)).map((o) => ({ id: o.id, name: o.name, code: o.components.script!.code }));
  }
  place(id: string): THREE.Object3D | null {
    const t = this.things.get(id);
    return t && !t.gone ? t.node : null;
  }

  /** Put the camera in the player's head, or behind them. */
  aim(camera: THREE.Camera) {
    const look = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, "YXZ"));
    camera.quaternion.copy(look);
    const eye = this.feet.clone();
    eye.y += EYE;
    if (this.scene.game.player === "third") {
      const back = new THREE.Vector3(0.4, 0.25, 4.2).applyQuaternion(look);
      const far = back.length();
      const hit = this.playerCollider && this.world.castRay(new RAPIER.Ray(eye, back.clone().normalize()), far, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, this.playerCollider);
      eye.addScaledVector(back.normalize(), hit ? Math.max(0.3, hit.timeOfImpact - 0.25) : far);
      eye.y = Math.max(eye.y, 0.2);
    }
    camera.position.copy(eye);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.scripts?.dispose();
    this.nav?.dispose();
    this.events.free();
    this.world.free();
  }
}
