import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import type { BatchedRenderer, ParticleSystem } from "three.quarks";
import type { ParticlePreset, ParticlesComponent } from "@backend/lib/studio3d/scene-types";

/** 3D Studio · fire, smoke, snow … (three.quarks, loaded when a scene first has particles). */

type Quarks = typeof import("three.quarks");

interface Look {
  life: [number, number];
  speed: [number, number];
  size: [number, number];
  rate: number;
  /** a cone's radius and angle, or "sky": falling from an area above */
  from: { radius: number; angle: number } | "sky";
  /** m/s², up is positive */
  lift: number;
  /** the size at the end of its life, against the start */
  grow: number;
  /** adds light (fire) or covers (smoke) */
  glow: boolean;
  /** the colours it goes through, on top of the chosen one */
  colors?: [string, string];
  alpha: number;
}
const LOOKS: Record<ParticlePreset, Look> = {
  fire: { life: [0.5, 1.1], speed: [0.8, 1.8], size: [0.35, 0.7], rate: 60, from: { radius: 0.25, angle: 0.15 }, lift: 1.5, grow: 0.15, glow: true, colors: ["#ffb14a", "#ff2a00"], alpha: 0.8 },
  smoke: { life: [2, 4], speed: [0.4, 0.9], size: [0.5, 1], rate: 16, from: { radius: 0.2, angle: 0.2 }, lift: 0.3, grow: 3, glow: false, alpha: 0.35 },
  sparks: { life: [0.4, 1], speed: [3, 7], size: [0.04, 0.09], rate: 70, from: { radius: 0.05, angle: 0.8 }, lift: -9, grow: 0.3, glow: true, colors: ["#fff2b0", "#ff7a00"], alpha: 1 },
  snow: { life: [6, 9], speed: [0.8, 1.4], size: [0.05, 0.12], rate: 120, from: "sky", lift: 0, grow: 1, glow: false, alpha: 0.9 },
  magic: { life: [1, 2.2], speed: [0.2, 0.7], size: [0.08, 0.2], rate: 35, from: { radius: 0.6, angle: 0.4 }, lift: 0.5, grow: 0.1, glow: true, alpha: 0.9 },
  fountain: { life: [1.2, 1.6], speed: [6, 7.5], size: [0.08, 0.18], rate: 160, from: { radius: 0.08, angle: 0.18 }, lift: -9.8, grow: 1.4, glow: false, alpha: 0.65 },
};

let dot: THREE.Texture | null = null;
/** a soft round dot */
function dotTexture(): THREE.Texture {
  if (dot) return dot;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, "rgba(255,255,255,1)");
  r.addColorStop(0.4, "rgba(255,255,255,0.6)");
  r.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  return (dot = new THREE.CanvasTexture(c));
}

function makeSystem(q: Quarks, p: ParticlesComponent): ParticleSystem {
  const l = LOOKS[p.preset];
  const between = ([a, b]: [number, number], k = 1) => new q.IntervalValue(a * k, b * k);
  const rgb = (hex: string) => {
    const c = new THREE.Color(hex);
    return new q.Vector3(c.r, c.g, c.b);
  };
  // white: the preset's own colours
  const own = l.colors && p.color.toLowerCase() === "#ffffff" ? l.colors : ([p.color, p.color] as const);
  const falling = l.from === "sky";
  const s = new q.ParticleSystem({
    duration: 5,
    looping: true,
    prewarm: true,
    worldSpace: true,
    startLife: between(l.life),
    startSpeed: between(l.speed),
    startSize: between(l.size, p.size),
    startColor: new q.ConstantColor(new q.Vector4(1, 1, 1, 1)),
    emissionOverTime: new q.ConstantValue(l.rate * p.amount),
    shape: l.from === "sky" ? new q.RectangleEmitter({ width: 20 * p.size, height: 20 * p.size, thickness: 1 }) : new q.ConeEmitter({ radius: l.from.radius * p.size, angle: l.from.angle, thickness: 1 }),
    material: new THREE.MeshBasicMaterial({ map: dotTexture(), transparent: true, depthWrite: false, blending: l.glow ? THREE.AdditiveBlending : THREE.NormalBlending, side: THREE.DoubleSide }),
    renderMode: q.RenderMode.BillBoard,
  });
  const curve = (a: number, b: number) => new q.PiecewiseBezier([[new q.Bezier(a, a + (b - a) / 3, a + ((b - a) * 2) / 3, b), 0]]);
  s.addBehavior(new q.SizeOverLife(curve(1, l.grow)));
  s.addBehavior(
    new q.ColorOverLife(
      new q.Gradient(
        [
          [rgb(own[0]), 0],
          [rgb(own[1]), 1],
        ],
        [
          [0, 0],
          [l.alpha, 0.12],
          [l.alpha * 0.7, 0.6],
          [0, 1],
        ],
      ),
    ),
  );
  if (l.lift) s.addBehavior(new q.ApplyForce(new q.Vector3(0, 1, 0), new q.ConstantValue(l.lift)));
  // emitters send particles along +z: up, or down for snow
  s.emitter.rotation.x = falling ? Math.PI / 2 : -Math.PI / 2;
  if (falling) s.emitter.position.y = 8;
  return s;
}

const renderers = new WeakMap<THREE.Scene, { renderer: BatchedRenderer; users: number }>();

export function Particles({ p }: { p: ParticlesComponent }) {
  const holder = useRef<THREE.Group>(null);
  const world = useThree((s) => s.scene);
  const [q, setQ] = useState<Quarks | null>(null);
  const own = useRef<BatchedRenderer | null>(null);
  const { preset, color, amount, size } = p;
  useEffect(() => {
    let alive = true;
    void import("three.quarks").then((m) => alive && setQ(m));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    const at = holder.current;
    if (!q || !at) return;
    let shared = renderers.get(world);
    if (!shared) {
      shared = { renderer: new q.BatchedRenderer(), users: 0 };
      shared.renderer.userData.helper = true;
      renderers.set(world, shared);
      world.add(shared.renderer);
    }
    const { renderer } = shared;
    const system = makeSystem(q, { preset, color, amount, size });
    at.add(system.emitter);
    renderer.addSystem(system);
    shared.users++;
    own.current = renderer;
    return () => {
      own.current = null;
      at.remove(system.emitter);
      renderer.deleteSystem(system);
      system.dispose();
      if (--shared.users === 0) {
        world.remove(renderer);
        renderers.delete(world);
      }
    };
  }, [q, world, preset, color, amount, size]);
  useFrame((s, dt) => {
    const r = own.current;
    if (!r) return;
    if (r.userData.at === s.clock.elapsedTime) return;
    r.userData.at = s.clock.elapsedTime;
    r.update(Math.min(dt, 0.1));
  });
  return <group ref={holder} userData={{ helper: true }} />;
}
