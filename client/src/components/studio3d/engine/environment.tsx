import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { Bloom, EffectComposer, N8AO, SMAA, ToneMapping, Vignette } from "@react-three/postprocessing";
import { useThree } from "@react-three/fiber";
import { Sky, Stars } from "@react-three/drei";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { ToneMappingMode } from "postprocessing";
import { groundOf } from "@backend/lib/studio3d/looks";
import { surfaceMaterial, useSky, useSurfaceMaps, type SkyMap } from "./looks";
import type { EffectSettings, SceneEnvironment, Vec3 } from "@backend/lib/studio3d/scene-types";

/** 3D Studio · the sky, the sun, the ground, and the picture effects. */

const SKY: Record<SceneEnvironment["sky"], { sun: Vec3; bg: string; sunColor: string; sunI: number; ambient: number; fog: string; reflect: number; /** brightness of the real sky, as seen and as light */ seen: number; light: number }> = {
  day: { sun: [60, 80, 40], bg: "#9cc7ee", sunColor: "#ffffff", sunI: 2.4, ambient: 0.55, fog: "#c9dcef", reflect: 0.35, seen: 0.75, light: 0.6 },
  sunset: { sun: [80, 8, -40], bg: "#f0a070", sunColor: "#ffb070", sunI: 1.8, ambient: 0.4, fog: "#e8b08a", reflect: 0.25, seen: 0.5, light: 0.4 },
  night: { sun: [-30, 60, -20], bg: "#0b1020", sunColor: "#9db4ff", sunI: 0.35, ambient: 0.18, fog: "#0b1020", reflect: 0.06, seen: 0.03, light: 0.05 },
  overcast: { sun: [20, 90, 10], bg: "#b8bec6", sunColor: "#eef2f6", sunI: 1.1, ambient: 0.8, fog: "#b8bec6", reflect: 0.4, seen: 0.8, light: 0.85 },
};
const SHADOW = { low: 1024, medium: 2048, high: 4096 };

/** Something for metal and glass to reflect (made here, nothing is downloaded). */
function Reflections({ strength }: { strength: number }) {
  const gl = useThree((s) => s.gl);
  const get = useThree((s) => s.get);
  useEffect(() => {
    const { scene } = get();
    const pmrem = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const target = pmrem.fromScene(room, 0.04);
    scene.environment = target.texture;
    return () => {
      scene.environment = null;
      target.dispose();
      room.dispose();
      pmrem.dispose();
    };
  }, [gl, get]);
  useEffect(() => {
    const { scene, invalidate } = get();
    scene.environmentIntensity = strength;
    invalidate();
  }, [get, strength]);
  return null;
}

/** The real sky: seen behind everything, and lighting and mirrored by it. Turned so its sun is where the scene's sun is. */
function RealSky({ map, turn, env }: { map: SkyMap; turn: number; env: SceneEnvironment }) {
  const gl = useThree((s) => s.gl);
  const get = useThree((s) => s.get);
  const { seen, light } = SKY[env.sky];
  useEffect(() => {
    const { scene } = get();
    const pmrem = new THREE.PMREMGenerator(gl);
    const target = pmrem.fromEquirectangular(map.light);
    scene.environment = target.texture;
    return () => {
      scene.environment = null;
      target.dispose();
      pmrem.dispose();
    };
  }, [gl, get, map]);
  useEffect(() => {
    const { scene, invalidate } = get();
    const was = scene.background;
    scene.background = map.texture;
    scene.backgroundRotation.set(0, turn, 0);
    scene.environmentRotation.set(0, turn, 0);
    scene.backgroundIntensity = seen / map.mean;
    scene.environmentIntensity = light / map.mean;
    invalidate();
    return () => {
      scene.background = was;
      scene.backgroundIntensity = 1;
    };
  }, [get, map, turn, seen, light]);
  return null;
}

/** Bare ground: its real surface, going on to the horizon (what can be walked on ends at the ground's size). */
function Ground({ env }: { env: SceneEnvironment }) {
  const surface = groundOf(env.groundColor);
  const maps = useSurfaceMaps(surface);
  const material = useMemo(() => (maps ? surfaceMaterial(maps, surface, true) : new THREE.MeshStandardMaterial()), [maps, surface]);
  useEffect(() => () => material.dispose(), [material]);
  const paint = <primitive key={material.uuid} object={material} attach="material" color={env.groundColor} roughness={1} />;
  return (
    <>
      {/* a little under 0, so a floor that lies level with the ground covers it */}
      <mesh name="ground" position={[0, -0.012, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow userData={{ ground: true }}>
        <planeGeometry args={[env.groundSize, env.groundSize]} />
        {paint}
      </mesh>
      {maps && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.06, 0]} userData={{ helper: true }} raycast={() => null}>
          <circleGeometry args={[Math.max(1500, env.groundSize * 2), 48]} />
          {paint}
        </mesh>
      )}
    </>
  );
}

export function World({ env, quality }: { env: SceneEnvironment; quality: EffectSettings["quality"] }) {
  const s = SKY[env.sky];
  const map = useSky(env.sky);
  const half = Math.min(env.groundSize / 2, 60);
  // the sun stands where it always did, as high as the picture shows it (low enough for shadows, high enough to light)
  const { sun, turn } = useMemo(() => {
    if (!map) return { sun: s.sun, turn: 0 };
    const around = Math.atan2(s.sun[2], s.sun[0]);
    const up = Math.min(1.1, Math.max(map.sun.up, 0.2));
    return { sun: [Math.cos(around) * Math.cos(up) * 110, Math.sin(up) * 110, Math.sin(around) * Math.cos(up) * 110] as Vec3, turn: map.sun.around - around };
  }, [map, s]);
  return (
    <>
      {!map && <color attach="background" args={[s.bg]} />}
      {env.fog && <fog attach="fog" args={[s.fog, env.groundSize * 0.08, env.groundSize * 0.6]} />}
      {map ? (
        <RealSky map={map} turn={turn} env={env} />
      ) : (
        <>
          {(env.sky === "day" || env.sky === "sunset") && <Sky distance={4500} sunPosition={s.sun} turbidity={env.sky === "sunset" ? 8 : 4} rayleigh={env.sky === "sunset" ? 3 : 1} />}
          {env.sky === "night" && <Stars radius={300} depth={60} count={4000} factor={6} fade />}
          {quality !== "low" && <Reflections strength={s.reflect} />}
          <hemisphereLight args={[s.bg, env.groundColor, s.ambient]} />
        </>
      )}
      <directionalLight
        key={`${half}:${quality}`}
        castShadow
        position={sun}
        color={s.sunColor}
        intensity={map ? s.sunI * 1.5 : s.sunI}
        shadow-mapSize={[SHADOW[quality], SHADOW[quality]]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.03}
        shadow-camera-left={-half}
        shadow-camera-right={half}
        shadow-camera-top={half}
        shadow-camera-bottom={-half}
        shadow-camera-far={600}
      />
      <Ground env={env} />
    </>
  );
}

export function Effects({ fx }: { fx: EffectSettings }) {
  if ((!fx.ao || fx.quality === "low") && !fx.vignette && fx.bloom <= 0) return null;
  return (
    <EffectComposer multisampling={0} enableNormalPass={false}>
      {fx.ao && fx.quality !== "low" ? <N8AO aoRadius={1.2} intensity={2} distanceFalloff={0.6} halfRes={fx.quality !== "high"} /> : <></>}
      {fx.bloom > 0 ? <Bloom mipmapBlur intensity={fx.bloom} luminanceThreshold={0.9} luminanceSmoothing={0.2} /> : <></>}
      {fx.vignette ? <Vignette eskil={false} offset={0.2} darkness={0.7} /> : <></>}
      {/* the passes above work on raw light: the picture is brought to screen colours last, as without them */}
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
      <SMAA />
    </EffectComposer>
  );
}

export const DPR: Record<EffectSettings["quality"], [number, number]> = { low: [0.75, 1], medium: [1, 1.5], high: [1, 2] };
