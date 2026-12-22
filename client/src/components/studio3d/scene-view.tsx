import { Component, Suspense, useEffect, useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Grid, KeyboardControls, OrbitControls, PointerLockControls, Sky, Stars, useGLTF, useKeyboardControls } from "@react-three/drei";
import { CapsuleCollider, ConvexHullCollider, CuboidCollider, Physics, RigidBody, type RapierRigidBody } from "@react-three/rapier";
import type { AssetInfo, MaterialKind, Scene, SceneEnvironment, SceneObject, Vec3 } from "@backend/lib/studio3d/scene-types";

/**
 * 3D Studio · draws a design's scene (backend/lib/studio3d/scene-types.ts: metres, y up, positions at an object's
 * base) and lets the user look around it:
 *   orbit — drag to rotate, scroll to zoom, right-drag to pan
 *   walk  — first person: click to capture the mouse, WASD / arrows to move, Shift to run, Space to jump, Esc to stop.
 *           Solid objects block the way (Rapier physics, loaded only in this mode).
 */

export type ViewMode = "orbit" | "walk";

const rad = (d: number) => (d * Math.PI) / 180;
const toEuler = (r: Vec3) => new THREE.Euler(rad(r[0]), rad(r[1]), rad(r[2]));

// ───────────── materials ─────────────

function Material({ kind, color }: { kind: MaterialKind; color: string }) {
  switch (kind) {
    case "glossy":
      return <meshStandardMaterial color={color} roughness={0.2} metalness={0.05} />;
    case "metal":
      return <meshStandardMaterial color={color} roughness={0.3} metalness={0.9} />;
    case "glass":
      return <meshPhysicalMaterial color={color} roughness={0.05} metalness={0} transparent opacity={0.35} depthWrite={false} />;
    case "emissive":
      return <meshStandardMaterial color={color} emissive={color} emissiveIntensity={1.5} />;
    case "wood":
      return <meshStandardMaterial color={color} roughness={0.75} />;
    case "concrete":
      return <meshStandardMaterial color={color} roughness={1} />;
    default:
      return <meshStandardMaterial color={color} roughness={0.9} />;
  }
}

/** a wedge 1 × 1 × 1 rising along +z (base centred on the origin, bottom at y = 0) */
function rampGeometry(): THREE.BufferGeometry {
  const a = [-0.5, 0, -0.5], b = [0.5, 0, -0.5], c = [0.5, 0, 0.5], d = [-0.5, 0, 0.5], e = [0.5, 1, 0.5], f = [-0.5, 1, 0.5];
  // counter-clockwise seen from outside, so normals face out
  const tris = [/* bottom */ a, b, c, a, c, d, /* back (+z) */ d, c, e, d, e, f, /* slope */ a, e, b, a, f, e, /* sides */ a, d, f, b, e, c];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(tris.flat(), 3));
  g.computeVertexNormals();
  return g;
}
const RAMP = rampGeometry();
const RAMP_HULL = new Float32Array([-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 1, 0.5, -0.5, 1, 0.5]);
const TRUNK = "#6b4a2b";

/** One built-in shape, sized by `size`, with its base at the group's origin. */
function Shape({ o }: { o: SceneObject }) {
  const [w, h, d] = o.size;
  const shadow = { castShadow: true, receiveShadow: true };
  const mat = <Material kind={o.material} color={o.color} />;
  switch (o.kind) {
    case "sphere":
      return (
        <mesh {...shadow} position={[0, h / 2, 0]} scale={[w, h, d]}>
          <sphereGeometry args={[0.5, 32, 16]} />
          {mat}
        </mesh>
      );
    case "cylinder":
      return (
        <mesh {...shadow} position={[0, h / 2, 0]} scale={[w, h, d]}>
          <cylinderGeometry args={[0.5, 0.5, 1, 32]} />
          {mat}
        </mesh>
      );
    case "cone":
      return (
        <mesh {...shadow} position={[0, h / 2, 0]} scale={[w, h, d]}>
          <coneGeometry args={[0.5, 1, 32]} />
          {mat}
        </mesh>
      );
    case "torus":
      // a ring lying on the ground: outer diameter = width / depth, thickness = height
      return (
        <mesh {...shadow} position={[0, h / 2, 0]} rotation={[-Math.PI / 2, 0, 0]} scale={[w, d, h / 0.3]}>
          <torusGeometry args={[0.35, 0.15, 16, 48]} />
          {mat}
        </mesh>
      );
    case "ramp":
      return (
        <mesh {...shadow} geometry={RAMP} scale={[w, h, d]}>
          {mat}
        </mesh>
      );
    case "tree":
      return (
        <group>
          <mesh castShadow position={[0, h * 0.2, 0]} scale={[w * 0.08, h * 0.4, d * 0.08]}>
            <cylinderGeometry args={[0.5, 0.6, 1, 8]} />
            <meshStandardMaterial color={TRUNK} roughness={1} />
          </mesh>
          <mesh castShadow position={[0, h * 0.65, 0]} scale={[w, h * 0.7, d]}>
            <icosahedronGeometry args={[0.5, 1]} />
            <meshStandardMaterial color={o.color} roughness={0.9} flatShading />
          </mesh>
        </group>
      );
    case "pine":
      return (
        <group>
          <mesh castShadow position={[0, h * 0.1, 0]} scale={[w * 0.08, h * 0.2, d * 0.08]}>
            <cylinderGeometry args={[0.5, 0.6, 1, 8]} />
            <meshStandardMaterial color={TRUNK} roughness={1} />
          </mesh>
          <mesh castShadow position={[0, h * 0.575, 0]} scale={[w, h * 0.85, d]}>
            <coneGeometry args={[0.5, 1, 10]} />
            <meshStandardMaterial color={o.color} roughness={0.9} flatShading />
          </mesh>
        </group>
      );
    default: // box, plane
      return (
        <mesh {...shadow} position={[0, h / 2, 0]} scale={[w, h, d]}>
          <boxGeometry />
          {mat}
        </mesh>
      );
  }
}

/** A library model, scaled to the object's size and stood on its base. */
function AssetModel({ url, size }: { url: string; size: Vec3 }) {
  const { scene } = useGLTF(url);
  const model = useMemo(() => {
    const copy = scene.clone(true);
    copy.traverse((n) => {
      if ((n as THREE.Mesh).isMesh) n.castShadow = n.receiveShadow = true;
    });
    const box = new THREE.Box3().setFromObject(copy);
    const natural = box.getSize(new THREE.Vector3());
    const s = natural.y > 1e-6 ? size[1] / natural.y : Math.max(...size) / Math.max(natural.x, natural.y, natural.z, 1e-6);
    const holder = new THREE.Group();
    copy.position.set(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
    holder.add(copy);
    holder.scale.setScalar(s);
    return holder;
  }, [scene, size]);
  return <primitive object={model} />;
}

/** While a model loads (or when it can't): its box, as a wireframe. */
function Placeholder({ size }: { size: Vec3 }) {
  return (
    <mesh position={[0, size[1] / 2, 0]} scale={size}>
      <boxGeometry />
      <meshBasicMaterial color="#888" wireframe />
    </mesh>
  );
}

class AssetBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function ObjectView({ o, assets }: { o: SceneObject; assets: Map<string, AssetInfo> }) {
  const asset = o.kind === "asset" && o.asset ? assets.get(o.asset) : undefined;
  return (
    <group position={o.position} rotation={toEuler(o.rotation)} name={o.id}>
      {o.kind === "asset" ? (
        asset ? (
          <AssetBoundary fallback={<Placeholder size={o.size} />}>
            <Suspense fallback={<Placeholder size={o.size} />}>
              <AssetModel url={asset.url} size={o.size} />
            </Suspense>
          </AssetBoundary>
        ) : (
          <Placeholder size={o.size} />
        )
      ) : (
        <Shape o={o} />
      )}
    </group>
  );
}

// ───────────── environment ─────────────

const SKY: Record<SceneEnvironment["sky"], { sun: Vec3; bg: string; sunColor: string; sunI: number; ambient: number; fog: string }> = {
  day: { sun: [60, 80, 40], bg: "#9cc7ee", sunColor: "#ffffff", sunI: 2.4, ambient: 0.55, fog: "#c9dcef" },
  sunset: { sun: [80, 8, -40], bg: "#f0a070", sunColor: "#ffb070", sunI: 1.8, ambient: 0.4, fog: "#e8b08a" },
  night: { sun: [-30, 60, -20], bg: "#0b1020", sunColor: "#9db4ff", sunI: 0.35, ambient: 0.18, fog: "#0b1020" },
  overcast: { sun: [20, 90, 10], bg: "#b8bec6", sunColor: "#eef2f6", sunI: 1.1, ambient: 0.8, fog: "#b8bec6" },
};

function Environment({ env }: { env: SceneEnvironment }) {
  const s = SKY[env.sky];
  const half = Math.min(env.groundSize / 2, 150);
  return (
    <>
      <color attach="background" args={[s.bg]} />
      {env.fog && <fog attach="fog" args={[s.fog, env.groundSize * 0.08, env.groundSize * 0.6]} />}
      {(env.sky === "day" || env.sky === "sunset") && <Sky distance={4500} sunPosition={s.sun} turbidity={env.sky === "sunset" ? 8 : 4} rayleigh={env.sky === "sunset" ? 3 : 1} />}
      {env.sky === "night" && <Stars radius={300} depth={60} count={4000} factor={6} fade />}
      <hemisphereLight args={[s.bg, env.groundColor, s.ambient]} />
      <directionalLight
        castShadow
        position={s.sun}
        color={s.sunColor}
        intensity={s.sunI}
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0004}
        shadow-camera-left={-half}
        shadow-camera-right={half}
        shadow-camera-top={half}
        shadow-camera-bottom={-half}
        shadow-camera-far={600}
      />
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[env.groundSize, env.groundSize]} />
        <meshStandardMaterial color={env.groundColor} roughness={1} />
      </mesh>
      <Grid
        position={[0, 0.01, 0]}
        args={[env.groundSize, env.groundSize]}
        cellSize={1}
        sectionSize={10}
        cellColor="#000000"
        sectionColor="#000000"
        cellThickness={0.3}
        sectionThickness={0.6}
        fadeDistance={Math.min(env.groundSize, 90)}
        fadeStrength={1.5}
        infiniteGrid={false}
      />
    </>
  );
}

// ───────────── framing ─────────────

/** centre and radius of everything in the scene (the ground's centre when it's empty) */
function bounds(scene: Scene): { center: THREE.Vector3; radius: number; maxZ: number } {
  if (!scene.objects.length) return { center: new THREE.Vector3(0, 0, 0), radius: 10, maxZ: 0 };
  const box = new THREE.Box3();
  for (const o of scene.objects) {
    const [w, h, d] = o.size;
    const r = Math.hypot(w, d) / 2;
    box.expandByPoint(new THREE.Vector3(o.position[0] - r, o.position[1], o.position[2] - r));
    box.expandByPoint(new THREE.Vector3(o.position[0] + r, o.position[1] + h, o.position[2] + r));
  }
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  return { center: sphere.center, radius: Math.max(sphere.radius, 3), maxZ: box.max.z };
}

/** Point `camera` (and the orbit controls) at the whole scene. */
function frameScene(camera: THREE.PerspectiveCamera, controls: { target: THREE.Vector3; update: () => void } | null, scene: Scene) {
  const { center, radius } = bounds(scene);
  const dist = radius * 1.7;
  camera.position.set(center.x + dist * 0.55, Math.max(center.y + dist * 0.6, 2), center.z + dist * 0.85);
  camera.near = 0.1;
  camera.far = 5000;
  camera.updateProjectionMatrix();
  controls?.target.set(center.x, center.y * 0.6, center.z);
  controls?.update();
}

/** Orbit mode: puts the camera where it sees the whole scene (on entering the mode, and when `frameKey` changes). */
function OrbitRig({ scene, frameKey }: { scene: Scene; frameKey: number }) {
  const getState = useThree((s) => s.get);
  const controls = useRef<React.ComponentRef<typeof OrbitControls>>(null);
  const latest = useRef(scene);
  useEffect(() => {
    latest.current = scene;
  }, [scene]);
  // only on entering orbit mode or an explicit re-frame, not on every scene change
  useEffect(() => frameScene(getState().camera as THREE.PerspectiveCamera, controls.current, latest.current), [getState, frameKey]);
  return <OrbitControls ref={controls} makeDefault maxPolarAngle={Math.PI / 2 - 0.02} minDistance={0.5} maxDistance={2000} />;
}

// ───────────── walking ─────────────

const KEYS = [
  { name: "forward", keys: ["KeyW", "ArrowUp"] },
  { name: "backward", keys: ["KeyS", "ArrowDown"] },
  { name: "left", keys: ["KeyA", "ArrowLeft"] },
  { name: "right", keys: ["KeyD", "ArrowRight"] },
  { name: "run", keys: ["ShiftLeft", "ShiftRight"] },
  { name: "jump", keys: ["Space"] },
];
type Key = "forward" | "backward" | "left" | "right" | "run" | "jump";
const EYE = 0.75; // eye height above the capsule's centre (centre 0.85 m + 0.75 = 1.6 m)

/** One frame of walking: the camera follows the body; the keys set its velocity along the ground. */
function walkStep(camera: THREE.Camera, b: RapierRigidBody, k: Record<Key, boolean>, start: Vec3) {
  const t = b.translation();
  camera.position.set(t.x, t.y + EYE, t.z);
  const forward = camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
  const side = new THREE.Vector3().crossVectors(forward, camera.up).normalize();
  const speed = k.run ? 9 : 4;
  const move = new THREE.Vector3()
    .addScaledVector(forward, Number(k.forward) - Number(k.backward))
    .addScaledVector(side, Number(k.right) - Number(k.left));
  if (move.lengthSq() > 0) move.normalize().multiplyScalar(speed);
  const v = b.linvel();
  const jump = k.jump && Math.abs(v.y) < 0.05 ? 5 : v.y;
  b.setLinvel({ x: move.x, y: jump, z: move.z }, true);
  // fell off the ground: back to the start
  if (t.y < -30) b.setTranslation({ x: start[0], y: start[1], z: start[2] }, true);
}

function Player({ start }: { start: Vec3 }) {
  const body = useRef<RapierRigidBody>(null);
  const [, get] = useKeyboardControls<Key>();
  useFrame(({ camera }) => {
    if (body.current) walkStep(camera, body.current, get(), start);
  });
  return (
    <RigidBody ref={body} colliders={false} type="dynamic" position={start} enabledRotations={[false, false, false]} canSleep={false} ccd friction={0}>
      <CapsuleCollider args={[0.55, 0.3]} />
    </RigidBody>
  );
}

/** Solid objects as collision shapes (their boxes; ramps as wedges; trees by their trunk). */
function Colliders({ scene }: { scene: Scene }) {
  return (
    <>
      <RigidBody type="fixed" colliders={false}>
        <CuboidCollider args={[scene.environment.groundSize / 2, 0.5, scene.environment.groundSize / 2]} position={[0, -0.5, 0]} />
      </RigidBody>
      {scene.objects
        .filter((o) => o.solid)
        .map((o) => {
          const [w, h, d] = o.size;
          return (
            <RigidBody key={o.id} type="fixed" colliders={false} position={o.position} rotation={toEuler(o.rotation)}>
              {o.kind === "ramp" ? (
                <ConvexHullCollider args={[RAMP_HULL.map((v, i) => v * o.size[i % 3])]} />
              ) : o.kind === "tree" || o.kind === "pine" ? (
                <CuboidCollider args={[Math.max(w * 0.05, 0.1), h / 2, Math.max(d * 0.05, 0.1)]} position={[0, h / 2, 0]} />
              ) : (
                <CuboidCollider args={[w / 2, Math.max(h / 2, 0.01), d / 2]} position={[0, h / 2, 0]} />
              )}
            </RigidBody>
          );
        })}
    </>
  );
}

/** Walk mode starts looking north (-z), level. */
function levelCamera(camera: THREE.PerspectiveCamera) {
  camera.rotation.set(0, 0, 0, "YXZ");
  camera.near = 0.05;
  camera.updateProjectionMatrix();
}

function WalkRig({ scene, start, onUnlock, onLock }: { scene: Scene; start: Vec3; onLock: () => void; onUnlock: () => void }) {
  const getState = useThree((s) => s.get);
  useEffect(() => levelCamera(getState().camera as THREE.PerspectiveCamera), [getState]);
  return (
    <>
      <PointerLockControls selector="#studio3d-walk-start" onLock={onLock} onUnlock={onUnlock} />
      <Physics gravity={[0, -9.81, 0]}>
        <Colliders scene={scene} />
        <Player start={start} />
      </Physics>
    </>
  );
}

// ───────────── the view ─────────────

export function SceneView({
  scene,
  assets,
  mode,
  frameKey,
  onWalkLock,
}: {
  scene: Scene;
  assets: AssetInfo[];
  mode: ViewMode;
  /** change it to re-frame the camera on the whole scene (orbit mode) */
  frameKey: number;
  /** walk mode: whether the mouse is captured */
  onWalkLock: (locked: boolean) => void;
}) {
  const byId = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  // where a walk starts: a few metres south of everything, facing it
  const start = useMemo<Vec3>(() => {
    const { center, maxZ } = bounds(scene);
    const half = scene.environment.groundSize / 2 - 1;
    return [THREE.MathUtils.clamp(center.x, -half, half), 1.2, THREE.MathUtils.clamp(maxZ + 6, -half, half)];
    // a new start only when entering walk mode
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  return (
    <KeyboardControls map={KEYS}>
      <Canvas shadows camera={{ fov: 60, position: [18, 14, 26], near: 0.1, far: 5000 }} dpr={[1, 2]} gl={{ antialias: true, preserveDrawingBuffer: true }}>
        <Environment env={scene.environment} />
        {scene.objects.map((o) => (
          <ObjectView key={o.id} o={o} assets={byId} />
        ))}
        {mode === "orbit" ? (
          <OrbitRig scene={scene} frameKey={frameKey} />
        ) : (
          <Suspense fallback={null}>
            <WalkRig scene={scene} start={start} onLock={() => onWalkLock(true)} onUnlock={() => onWalkLock(false)} />
          </Suspense>
        )}
      </Canvas>
    </KeyboardControls>
  );
}
