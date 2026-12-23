import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { OrbitControls as Orbit } from "three-stdlib";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { GizmoHelper, GizmoViewport, Grid, OrbitControls, TransformControls } from "@react-three/drei";
import { LIMITS, type AnimationKey, type SceneObject, type Vec3 } from "@backend/lib/studio3d/scene-types";
import { EngineContext, newEngine, useEngine } from "../engine/context";
import { DPR, Effects, World } from "../engine/environment";
import { SceneObjects } from "../engine/objects";
import { toEuler } from "../engine/shapes";
import { pose } from "../engine/sim";
import { degreesOf, fileMap, round, round3, topmost, useEditor, useEditorStore } from "./state";

/** 3D Studio · the scene being edited: look around, pick, and move, turn or size what is picked. */

/** the view stays where it was when the editor comes back from Play */
const lastView = new Map<string, { position: Vec3; target: Vec3 }>();

export function Viewport() {
  const scene = useEditor((e) => e.scene);
  const assets = useEditor((e) => e.assets);
  const media = useEditor((e) => e.media);
  const files = useMemo(() => fileMap(assets, media), [assets, media]);
  const engine = useMemo(() => newEngine(files, true), [files]);
  const store = useEditorStore();
  const moves = scene.objects.some((o) => o.components.particles || o.components.material?.map?.type === "video");
  return (
    <EngineContext.Provider value={engine}>
      <Canvas
        shadows
        dpr={DPR[scene.effects.quality]}
        // still scenes are only drawn when something changes
        frameloop={moves ? "always" : "demand"}
        camera={{ fov: 50, near: 0.05, far: 5000, position: [12, 9, 16] }}
        gl={{ antialias: true, preserveDrawingBuffer: false }}
        onCreated={({ gl }) => (gl.shadowMap.type = THREE.PCFShadowMap)}
        onPointerMissed={(e) => e.button === 0 && !e.shiftKey && store.getState().pick([])}
      >
        <World env={scene.environment} quality={scene.effects.quality} />
        <Pickable>
          <SceneObjects objects={scene.objects} />
        </Pickable>
        <Helpers />
        <Effects fx={scene.effects} />
      </Canvas>
    </EngineContext.Provider>
  );
}

/** ids from the scene's top down to the drawn thing; null when part of it is hidden */
function chainOf(node: THREE.Object3D): string[] | null {
  const chain: string[] = [];
  for (let n: THREE.Object3D | null = node; n; n = n.parent) {
    if (!n.visible) return null;
    if (n.userData.id) chain.unshift(n.userData.id as string);
  }
  return chain;
}

function Pickable({ children }: { children: React.ReactNode }) {
  const store = useEditorStore();
  /** what is under the pointer that can be picked */
  const under = (e: ThreeEvent<MouseEvent>): string[] | null => {
    const byId = new Map(store.getState().scene.objects.map((o) => [o.id, o]));
    for (const hit of e.intersections) {
      const chain = chainOf(hit.object);
      if (chain?.length && !chain.some((id) => byId.get(id)?.locked)) return chain;
    }
    return null;
  };
  return (
    <group
      onClick={(e) => {
        e.stopPropagation();
        if (e.delta > 4 || e.button !== 0) return;
        const chain = under(e);
        // a click picks the whole group, a double click goes one level into it, Alt picks exactly the thing
        if (chain) store.getState().pick([e.altKey ? chain.at(-1)! : chain[0]], e.shiftKey);
        else store.getState().pick([]);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        const chain = under(e);
        if (!chain) return;
        const { picked, pick, view } = store.getState();
        const at = chain.findLastIndex((id) => picked.includes(id));
        if (at >= 0 && at < chain.length - 1) pick([chain[at + 1]]);
        else view?.frame([chain.at(-1)!]);
      }}
    >
      {children}
    </group>
  );
}

function Helpers() {
  const store = useEditorStore();
  const { nodes } = useEngine();
  const get = useThree((s) => s.get);
  const invalidate = useThree((s) => s.invalidate);
  const helpers = useRef<THREE.Group>(null);
  const orbit = useRef<Orbit>(null);
  const designId = useEditor((e) => e.design.id);
  const groundSize = useEditor((e) => e.scene.environment.groundSize);
  const count = useEditor((e) => e.scene.objects.length);

  useLayoutEffect(() => {
    const boxOf = (ids?: string[]) => {
      const box = new THREE.Box3();
      const { scene } = store.getState();
      for (const o of scene.objects) {
        if (ids ? !ids.includes(o.id) : o.parent) continue;
        const n = nodes.get(o.id);
        if (n) box.union(new THREE.Box3().setFromObject(n));
      }
      return box;
    };
    const frame = (ids?: string[]) => {
      const box = boxOf(ids);
      if (box.isEmpty()) box.set(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 3, 5));
      const camera = get().camera as THREE.PerspectiveCamera;
      const c = orbit.current;
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      const way = camera.position.clone().sub(c?.target ?? new THREE.Vector3()).normalize();
      way.y = Math.max(way.y, 0.25);
      const far = (Math.max(sphere.radius, 0.5) / Math.sin((camera.fov * Math.PI) / 360) / Math.min(1, camera.aspect)) * 1.1;
      camera.position.copy(sphere.center).addScaledVector(way.normalize(), far);
      c?.target.copy(sphere.center);
      c?.update();
      invalidate();
    };
    store.setState({
      view: {
        frame,
        centre() {
          const { camera } = get();
          const ray = new THREE.Raycaster();
          ray.setFromCamera(new THREE.Vector2(0, 0), camera);
          const at = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
          const half = store.getState().scene.environment.groundSize / 2;
          const target = orbit.current?.target ?? new THREE.Vector3();
          const p = at && at.distanceTo(camera.position) < 200 ? at : target;
          return [round(THREE.MathUtils.clamp(p.x, -half, half)), 0, round(THREE.MathUtils.clamp(p.z, -half, half))];
        },
        capture() {
          const { gl, scene, camera, size } = get();
          const hidden: THREE.Object3D[] = [];
          scene.traverse((n) => {
            if ((n === helpers.current || n.userData.marker) && n.visible) hidden.push(n);
          });
          const ratio = gl.getPixelRatio();
          for (const n of hidden) n.visible = false;
          try {
            gl.setPixelRatio(Math.min(ratio, 1920 / size.width));
            gl.render(scene, camera);
            return gl.domElement.toDataURL("image/jpeg", 0.92);
          } finally {
            for (const n of hidden) n.visible = true;
            gl.setPixelRatio(ratio);
            invalidate();
          }
        },
        camera() {
          const camera = get().camera as THREE.PerspectiveCamera;
          return { position: round3(camera.position), rotation: degreesOf(camera.quaternion.toArray() as [number, number, number, number]), fov: 50 };
        },
        nodes: () => nodes,
      },
    });
    return () => store.setState({ view: null });
  }, [store, nodes, get, invalidate]);

  // where the view was; the first time, everything
  useEffect(() => {
    const c = orbit.current;
    const camera = get().camera;
    const was = lastView.get(designId);
    if (was && c) {
      camera.position.set(...was.position);
      c.target.set(...was.target);
      c.update();
    } else store.getState().view?.frame();
    return () => {
      if (c) lastView.set(designId, { position: camera.position.toArray(), target: c.target.toArray() });
    };
  }, [designId, get, store]);
  // the first objects of an empty scene: show them
  const empty = useRef(count === 0);
  useEffect(() => {
    if (empty.current && count > 1) store.getState().view?.frame();
    empty.current = count === 0;
  }, [count, store]);

  return (
    <>
      <OrbitControls ref={orbit} makeDefault enableDamping={false} maxDistance={3000} minDistance={0.2} />
      <Preview />
      <group ref={helpers} userData={{ helper: true }}>
        <Grid position={[0, 0.012, 0]} args={[groundSize, groundSize]} cellSize={1} cellThickness={0.5} cellColor="#6b7280" sectionSize={10} sectionThickness={0.9} sectionColor="#4b5563" fadeDistance={120} fadeStrength={1.5} />
        <Outlines />
        <Handles />
        <StartMarker />
      </group>
      <GizmoHelper alignment="bottom-right" margin={[56, 56]}>
        <GizmoViewport axisColors={["#e5484d", "#46a758", "#3e8bff"]} labelColor="white" />
      </GizmoHelper>
    </>
  );
}

/** Where the player starts, when it is set. */
function StartMarker() {
  const game = useEditor((e) => e.scene.game);
  if (!game.start || game.player === "orbit") return null;
  return (
    <group position={game.start} rotation={[0, (game.heading * Math.PI) / 180, 0]}>
      <mesh position={[0, 0.85, 0]}>
        <capsuleGeometry args={[0.3, 1.1, 4, 12]} />
        <meshBasicMaterial color="#3e8bff" wireframe transparent opacity={0.5} />
      </mesh>
      <mesh position={[0, 0.05, -0.7]} rotation={[-Math.PI / 2, 0, 0]}>
        <coneGeometry args={[0.18, 0.5, 3]} />
        <meshBasicMaterial color="#3e8bff" />
      </mesh>
    </group>
  );
}

function fit(h: THREE.Box3Helper, n: THREE.Object3D | undefined) {
  h.visible = !!n && !h.box.setFromObject(n).isEmpty();
}
const MAX_OUTLINES = 30;
/** A frame around everything picked. */
function Outlines() {
  const picked = useEditor((e) => e.picked);
  const { nodes } = useEngine();
  const group = useRef<THREE.Group>(null);
  useEffect(() => {
    const g = group.current;
    if (!g) return;
    const boxes = picked.slice(0, MAX_OUTLINES).map((id) => {
      const h = new THREE.Box3Helper(new THREE.Box3(), new THREE.Color("#ff9f1a"));
      (h.material as THREE.LineBasicMaterial).toneMapped = false;
      h.userData.of = id;
      return h;
    });
    if (boxes.length) g.add(...boxes);
    return () => {
      for (const h of boxes) {
        g.remove(h);
        h.dispose();
      }
    };
  }, [picked]);
  useFrame(() => {
    for (const h of (group.current?.children ?? []) as THREE.Box3Helper[]) fit(h, nodes.get(h.userData.of as string));
  });
  return <group ref={group} />;
}

/** Put an animated object where it is at the previewed moment, and back afterwards. */
function Preview() {
  const preview = useEditor((e) => e.preview);
  const o = useEditor((e) => (e.preview ? e.scene.objects.find((x) => x.id === e.preview!.id) : undefined));
  const { nodes } = useEngine();
  const invalidate = useThree((s) => s.invalidate);
  useLayoutEffect(() => {
    const n = o && nodes.get(o.id);
    const a = o?.components.animation;
    if (!n || !o || !a || !preview) return;
    const out = { p: new THREE.Vector3(...o.position), q: new THREE.Quaternion().setFromEuler(toEuler(o.rotation)), s: new THREE.Vector3(...o.scale) };
    pose(a, preview.t, out);
    n.position.copy(out.p);
    n.quaternion.copy(out.q);
    n.scale.copy(out.s);
    invalidate();
    return () => {
      restore(n, o);
      invalidate();
    };
  }, [preview, o, nodes, invalidate]);
  return null;
}
function restore(n: THREE.Object3D, o: SceneObject) {
  n.position.set(...o.position);
  n.rotation.copy(toEuler(o.rotation));
  n.scale.set(...o.scale);
}

/** Put a change of an object's place into its animation at a moment. */
export function withKey(keys: AnimationKey[], t: number, set: Omit<AnimationKey, "t">): AnimationKey[] {
  const at = keys.findIndex((k) => Math.abs(k.t - t) < 0.02);
  if (at >= 0) return keys.map((k, i) => (i === at ? { ...k, ...set } : k));
  if (keys.length >= LIMITS.keys) return keys;
  return [...keys, { t: round(t), ...set }].sort((a, b) => a.t - b.t);
}

function Handles() {
  const store = useEditorStore();
  const picked = useEditor((e) => e.picked);
  const objects = useEditor((e) => e.scene.objects);
  const tool = useEditor((e) => e.tool);
  const snap = useEditor((e) => e.snap);
  const locked = useEditor((e) => e.locked);
  const preview = useEditor((e) => e.preview);
  const { nodes } = useEngine();
  const [pivot] = useState(() => new THREE.Object3D());
  const from = useRef<{ inverse: THREE.Matrix4; at: { id: string; world: THREE.Matrix4 }[] } | null>(null);
  const top = useMemo(() => {
    const ids = topmost(objects, picked);
    const byId = new Map(objects.map((o) => [o.id, o]));
    return ids.some((id) => byId.get(id)?.locked) ? [] : ids;
  }, [objects, picked]);

  // at the object (one), or between them (several)
  useLayoutEffect(() => {
    if (from.current) return;
    const world = top.flatMap((id) => nodes.get(id) ?? []);
    if (!world.length) return;
    for (const n of world) n.updateWorldMatrix(true, false);
    pivot.position.set(0, 0, 0);
    for (const n of world) pivot.position.add(new THREE.Vector3().setFromMatrixPosition(n.matrixWorld));
    pivot.position.divideScalar(world.length);
    if (world.length === 1) world[0].getWorldQuaternion(pivot.quaternion);
    else pivot.quaternion.identity();
    pivot.scale.setScalar(1);
    pivot.updateMatrixWorld(true);
  }, [top, objects, nodes, pivot, tool, preview]);

  if (!top.length || tool === "select" || locked) return null;

  const begin = () => {
    pivot.updateMatrixWorld(true);
    from.current = {
      inverse: pivot.matrixWorld.clone().invert(),
      at: top.flatMap((id) => {
        const n = nodes.get(id);
        n?.updateWorldMatrix(true, false);
        return n ? { id, world: n.matrixWorld.clone() } : [];
      }),
    };
  };
  const drag = () => {
    if (!from.current) return;
    pivot.updateMatrixWorld(true);
    const delta = pivot.matrixWorld.clone().multiply(from.current.inverse);
    for (const { id, world } of from.current.at) {
      const n = nodes.get(id);
      if (!n?.parent) continue;
      n.parent.matrixWorld.clone().invert().multiply(delta.clone().multiply(world)).decompose(n.position, n.quaternion, n.scale);
    }
  };
  const end = () => {
    const start = from.current;
    from.current = null;
    if (!start) return;
    const { update, preview, scene } = store.getState();
    const parents = new Set(scene.objects.map((o) => o.parent));
    update(
      start.at.map((a) => a.id),
      (o) => {
        const n = nodes.get(o.id);
        if (!n) return o;
        const set = tool === "move" ? { position: round3(n.position) } : tool === "rotate" ? { rotation: degreesOf(n.quaternion.toArray() as [number, number, number, number]).map(round) as Vec3 } : { scale: round3(n.scale) };
        const { animation, mesh } = o.components;
        if (animation && preview?.id === o.id) return { ...o, components: { ...o.components, animation: { ...animation, keys: withKey(animation.keys, preview.t, set) } } };
        // several at once also move each other's places
        const moved = { ...o, ...set, ...(start.at.length > 1 ? { position: round3(n.position) } : {}) };
        if (tool === "scale" && mesh && mesh.shape !== "model" && !parents.has(o.id)) {
          // a shape alone gets a new size in metres; its scale stays
          const size = mesh.size.map((v, i) => round(THREE.MathUtils.clamp(v * Math.abs(n.scale.getComponent(i) / o.scale[i]), 0.01, LIMITS.size))) as Vec3;
          n.scale.set(...o.scale);
          return { ...moved, scale: o.scale, components: { ...o.components, mesh: { ...mesh, size } } };
        }
        return tool === "scale" ? { ...moved, scale: round3(n.scale).map((v) => THREE.MathUtils.clamp(v, 0.001, LIMITS.scale)) as Vec3 } : moved;
      },
    );
    pivot.scale.setScalar(1);
  };
  return (
    <>
      <primitive object={pivot} />
      <TransformControls
        object={pivot}
        mode={tool === "move" ? "translate" : tool}
        space={tool === "move" ? "world" : "local"}
        size={0.8}
        translationSnap={snap || null}
        rotationSnap={snap ? Math.PI / 12 : null}
        scaleSnap={snap ? 0.1 : null}
        onMouseDown={begin}
        onObjectChange={drag}
        onMouseUp={end}
      />
    </>
  );
}
