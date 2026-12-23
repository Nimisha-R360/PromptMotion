import { Component, Suspense, memo, use, useCallback, useEffect, useMemo, type ReactNode } from "react";
import * as THREE from "three";
import { useGLTF } from "@react-three/drei";
import { DEFAULT_MATERIAL, type LightComponent, type MeshComponent, type MaterialComponent, type SceneObject, type Vec3 } from "@backend/lib/studio3d/scene-types";
import { useEngine } from "./context";
import { plantOf } from "@backend/lib/studio3d/looks";
import { Cover, Surface } from "./materials";
import { Particles } from "./particles";
import { csgGeometry, shapeGeometry, toEuler } from "./shapes";

/** 3D Studio · draws a scene's objects as the tree they are. */

const TRUNK = "#6b4a2b";

function Plant({ pine, size: [w, h, d], m }: { pine: boolean; size: Vec3; m: MaterialComponent }) {
  const trunk = pine ? 0.2 : 0.4;
  return (
    <group>
      <mesh castShadow position={[0, (h * trunk) / 2, 0]} scale={[w * 0.08, h * trunk, d * 0.08]}>
        <cylinderGeometry args={[0.5, 0.6, 1, 8]} />
        <meshStandardMaterial color={TRUNK} roughness={1} />
      </mesh>
      <mesh castShadow position={[0, h * (pine ? 0.575 : 0.65), 0]} scale={[w, h * (pine ? 0.85 : 0.7), d]}>
        {pine ? <coneGeometry args={[0.5, 1, 10]} /> : <icosahedronGeometry args={[0.5, 1]} />}
        <Surface m={m} flat />
      </mesh>
    </group>
  );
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

class Boundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** A model, scaled to the object's size and stood on its base. */
function Model({ url, size }: { url: string; size: Vec3 }) {
  const { scene } = useGLTF(url, false);
  const [w, h, d] = size;
  const model = useMemo(() => {
    const copy = scene.clone(true);
    copy.traverse((n) => {
      if ((n as THREE.Mesh).isMesh) n.castShadow = n.receiveShadow = true;
    });
    const box = new THREE.Box3().setFromObject(copy);
    const natural = box.getSize(new THREE.Vector3());
    const s = natural.y > 1e-6 ? h / natural.y : Math.max(w, h, d) / Math.max(natural.x, natural.y, natural.z, 1e-6);
    const holder = new THREE.Group();
    copy.position.sub(new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2));
    holder.add(copy);
    holder.scale.setScalar(s);
    return holder;
  }, [scene, w, h, d]);
  return <primitive object={model} />;
}

/** A baked tree or bush, made to fill the object's box. A foliage colour that isn't green (blossom, autumn) shows. */
function Grown({ url, size: [w, h, d], color, turn }: { url: string; size: Vec3; color: string; turn: number }) {
  const { scene } = useGLTF(url, false);
  const plant = useMemo(() => {
    const copy = scene.clone(true);
    const c = new THREE.Color(color);
    const { h: hue, s } = c.getHSL({ h: 0, s: 0, l: 0 });
    const own = s > 0.15 && (hue < 0.15 || hue > 0.5);
    const mine: THREE.Material[] = [];
    copy.traverse((n) => {
      const mesh = n as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = mesh.receiveShadow = true;
      if (own && (mesh.material as THREE.Material).name === "leaves") {
        const leaves = (mesh.material as THREE.MeshStandardMaterial).clone();
        leaves.color.copy(c).multiplyScalar(2.2);
        mine.push(leaves);
        mesh.material = leaves;
      }
    });
    const box = new THREE.Box3().setFromObject(copy);
    const natural = box.getSize(new THREE.Vector3());
    const holder = new THREE.Group();
    copy.position.set(-(box.min.x + box.max.x) / 2, -Math.max(box.min.y, 0), -(box.min.z + box.max.z) / 2);
    const inner = new THREE.Group();
    inner.add(copy);
    inner.rotation.y = turn;
    holder.add(inner);
    const wide = (w + d) / 2 / ((natural.x + natural.z) / 2);
    holder.scale.set(wide, h / natural.y, wide);
    return { holder, mine };
  }, [scene, w, h, d, color, turn]);
  useEffect(() => () => plant.mine.forEach((m) => m.dispose()), [plant]);
  return <primitive object={plant.holder} />;
}

function Combined({ mesh, m, name }: { mesh: MeshComponent; m: MaterialComponent; name: string }) {
  const geometry = use(csgGeometry(mesh.csg!, mesh.csgSize!));
  return (
    <mesh castShadow receiveShadow geometry={geometry} scale={mesh.size} dispose={null}>
      <Cover m={m} name={name} shape="csg" />
    </mesh>
  );
}

function Shape({ mesh, m, name, id }: { mesh: MeshComponent; m: MaterialComponent; name: string; id: string }) {
  const { files, editing } = useEngine();
  const grown = m.map ? null : plantOf(mesh.shape, name, m.color, id);
  const url = grown && files[`plant:${grown}`];
  if (url) {
    const simple = <Basic mesh={mesh} m={m} name={name} />;
    const plant = <Grown url={url} size={mesh.size} color={m.color} turn={(id.length * 1.7 + id.charCodeAt(id.length - 1)) % 6.28} />;
    return <Boundary fallback={simple}>{editing ? <Suspense fallback={simple}>{plant}</Suspense> : plant}</Boundary>;
  }
  return <Basic mesh={mesh} m={m} name={name} />;
}

function Basic({ mesh, m, name }: { mesh: MeshComponent; m: MaterialComponent; name: string }) {
  const { files } = useEngine();
  if (mesh.shape === "tree" || mesh.shape === "pine") return <Plant pine={mesh.shape === "pine"} size={mesh.size} m={m} />;
  if (mesh.shape === "csg") return <Combined mesh={mesh} m={m} name={name} />;
  if (mesh.shape === "model") {
    const url = files[mesh.asset!];
    return url ? <Model url={url} size={mesh.size} /> : <Placeholder size={mesh.size} />;
  }
  return (
    // the geometry is shared by every object of this shape: never freed with one of them
    <mesh castShadow receiveShadow geometry={shapeGeometry(mesh.shape)} scale={mesh.size} dispose={null}>
      <Cover m={m} name={name} shape={mesh.shape} />
    </mesh>
  );
}

function Light({ l }: { l: LightComponent }) {
  const target = useMemo(() => {
    const t = new THREE.Object3D();
    t.position.set(0, -1, 0);
    return t;
  }, []);
  // candela: 1 = a candle, 10 = a room lamp
  const candela = l.intensity * 4;
  if (l.type === "point") return <pointLight color={l.color} intensity={candela} distance={l.distance} castShadow={l.castShadow} shadow-bias={-0.002} />;
  return (
    <>
      <primitive object={target} />
      {l.type === "spot" ? (
        <spotLight color={l.color} intensity={candela * 3} distance={l.distance} angle={(l.angle * Math.PI) / 180} penumbra={0.4} castShadow={l.castShadow} shadow-bias={-0.001} target={target} />
      ) : (
        <directionalLight color={l.color} intensity={l.intensity / 10} castShadow={l.castShadow} shadow-bias={-0.0005} shadow-camera-left={-40} shadow-camera-right={40} shadow-camera-top={40} shadow-camera-bottom={-40} target={target} />
      )}
    </>
  );
}

/** Something to click on in the editor for an object that has nothing to see. */
function Marker({ o }: { o: SceneObject }) {
  const { light, camera, particles, audio } = o.components;
  const color = light?.color ?? (camera ? "#4aa3ff" : particles ? particles.color : audio ? "#b07cff" : "#ffffff");
  return (
    <group userData={{ marker: true }}>
      <mesh>
        {camera ? <coneGeometry args={[0.25, 0.4, 4]} /> : <octahedronGeometry args={[light || particles || audio ? 0.2 : 0.12]} />}
        <meshBasicMaterial color={color} wireframe={!light} transparent opacity={0.85} depthTest={false} />
      </mesh>
      {camera && (
        // which way it looks (-z)
        <mesh position={[0, 0, -0.5]} rotation={[-Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.02, 0.02, 0.6]} />
          <meshBasicMaterial color={color} depthTest={false} />
        </mesh>
      )}
    </group>
  );
}

const Node = memo(function Node({ o, tree }: { o: SceneObject; tree: Map<string | null, SceneObject[]> }) {
  const { nodes, editing } = useEngine();
  const { mesh, material = DEFAULT_MATERIAL, light, particles } = o.components;
  const { id } = o;
  const ref = useCallback(
    (g: THREE.Group | null) => {
      if (g) nodes.set(id, g);
      else nodes.delete(id);
    },
    [nodes, id],
  );
  const rotation = useMemo(() => toEuler(o.rotation), [o.rotation]);
  const shape = mesh && <Shape mesh={mesh} m={material} name={o.name} id={id} />;
  return (
    <group ref={ref} name={id} userData={{ id }} position={o.position} rotation={rotation} scale={o.scale} visible={o.visible}>
      {mesh && (
        <Boundary key={`${mesh.shape}:${mesh.asset}`} fallback={<Placeholder size={mesh.size} />}>
          {/* playing: everything is there before the game starts, so physics sees all of it */}
          {editing ? <Suspense fallback={<Placeholder size={mesh.size} />}>{shape}</Suspense> : shape}
        </Boundary>
      )}
      {light && <Light l={light} />}
      {particles && <Particles p={particles} />}
      {editing && !mesh && <Marker o={o} />}
      {tree.get(id)?.map((c) => (
        <Node key={c.id} o={c} tree={tree} />
      ))}
    </group>
  );
});

export function SceneObjects({ objects }: { objects: SceneObject[] }) {
  const tree = useMemo(() => {
    const t = new Map<string | null, SceneObject[]>();
    for (const o of objects) {
      const list = t.get(o.parent);
      if (list) list.push(o);
      else t.set(o.parent, [o]);
    }
    return t;
  }, [objects]);
  return (
    <>
      {tree.get(null)?.map((o) => (
        <Node key={o.id} o={o} tree={tree} />
      ))}
    </>
  );
}
