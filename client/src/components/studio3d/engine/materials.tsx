import { useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { surfaceOf } from "@backend/lib/studio3d/looks";
import type { MaterialComponent, MaterialKind, Shape } from "@backend/lib/studio3d/scene-types";
import { useEngine } from "./context";
import { surfaceMaterial, useSurfaceMaps, waterMaterial } from "./looks";

/** 3D Studio · how surfaces look: a preset, with the object's own settings on top, and a picture or a clip on it. */

const PRESETS: Record<MaterialKind, { roughness: number; metalness: number; opacity?: number; glow?: boolean }> = {
  matte: { roughness: 0.9, metalness: 0 },
  glossy: { roughness: 0.2, metalness: 0.05 },
  metal: { roughness: 0.3, metalness: 0.9 },
  glass: { roughness: 0.03, metalness: 0, opacity: 0.22 },
  emissive: { roughness: 0.6, metalness: 0, glow: true },
  wood: { roughness: 0.75, metalness: 0 },
  concrete: { roughness: 1, metalness: 0 },
  plaster: { roughness: 0.95, metalness: 0 },
  brick: { roughness: 1, metalness: 0 },
  stone: { roughness: 1, metalness: 0 },
  tiles: { roughness: 0.5, metalness: 0 },
  marble: { roughness: 0.25, metalness: 0 },
  paving: { roughness: 1, metalness: 0 },
  roof: { roughness: 1, metalness: 0 },
  grass: { roughness: 1, metalness: 0 },
  foliage: { roughness: 0.9, metalness: 0 },
  soil: { roughness: 1, metalness: 0 },
  fabric: { roughness: 1, metalness: 0 },
  leather: { roughness: 0.55, metalness: 0 },
  water: { roughness: 0.04, metalness: 0, opacity: 0.86 },
  plain: { roughness: 0.9, metalness: 0 },
};
export const presetValues = (m: MaterialComponent) => {
  const p = PRESETS[m.preset];
  return { roughness: m.roughness ?? p.roughness, metalness: m.metalness ?? p.metalness, opacity: m.opacity ?? p.opacity ?? 1, glow: !!p.glow };
};

function useSurface(map: MaterialComponent["map"]): THREE.Texture | null {
  const { files, videos } = useEngine();
  const url = map && files[map.media];
  const type = map?.type;
  const [loaded, setLoaded] = useState<{ url: string; texture: THREE.Texture } | null>(null);
  useEffect(() => {
    if (!url) return;
    let alive = true;
    let texture: THREE.Texture | null = null;
    const use = (t: THREE.Texture) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 8;
      setLoaded({ url, texture: t });
    };
    if (type === "video") {
      const v = document.createElement("video");
      Object.assign(v, { src: url, muted: true, loop: true, playsInline: true, preload: "auto" });
      texture = new THREE.VideoTexture(v);
      videos.add(v);
      use(texture);
      void v.play().catch(() => undefined);
      return () => {
        v.pause();
        v.removeAttribute("src");
        v.load();
        videos.delete(v);
        texture?.dispose();
      };
    }
    new THREE.TextureLoader().load(
      url,
      (t) => {
        texture = t;
        if (alive) use(t);
        else t.dispose();
      },
      undefined,
      () => undefined, // missing or broken: the plain colour stays
    );
    return () => {
      alive = false;
      texture?.dispose();
    };
  }, [url, type, videos]);
  const texture = loaded?.url === url ? loaded?.texture : undefined;
  const [across, up] = map?.repeat ?? [1, 1];
  useEffect(() => {
    texture?.repeat.set(across, up);
  }, [texture, across, up]);
  return texture ?? null;
}

const clock = { value: 0 };
function Water({ m }: { m: MaterialComponent }) {
  const { editing } = useEngine();
  const v = presetValues(m.preset === "water" ? m : { ...m, preset: "water", roughness: undefined });
  const material = useMemo(() => waterMaterial(clock), []);
  useEffect(() => () => material.dispose(), [material]);
  // the editor only draws when something changes, so its water is still
  useFrame((s) => {
    if (!editing) clock.value = s.clock.elapsedTime;
  });
  return <primitive object={material} attach="material" color={m.color} roughness={v.roughness} metalness={v.metalness} transparent opacity={v.opacity} envMapIntensity={1.6} />;
}

/** What an object is covered with: a real surface when its look or its name says so, else its plain colour. */
export function Cover({ m, name, shape }: { m: MaterialComponent; name: string; shape: Shape | "csg" }) {
  // the user's own picture or clip always wins
  const surface = m.map ? null : surfaceOf(m.preset, name, m.color, shape);
  const maps = useSurfaceMaps(surface === "water" ? null : surface);
  const material = useMemo(() => (maps && surface && surface !== "water" ? surfaceMaterial(maps, surface, surface === "grass") : null), [maps, surface]);
  useEffect(() => () => material?.dispose(), [material]);
  if (surface === "water") return <Water m={m} />;
  if (!material) return <Surface m={m} />;
  const v = presetValues(m);
  return <primitive key={material.uuid} object={material} attach="material" color={m.color} roughness={v.roughness} metalness={v.metalness} transparent={v.opacity < 1} opacity={v.opacity} />;
}

export function Surface({ m, flat }: { m: MaterialComponent; flat?: boolean }) {
  const v = presetValues(m);
  const map = useSurface(m.map);
  // with a picture on it, the colour would tint it: only the picture shows
  const color = map ? "#ffffff" : m.color;
  const key = useMemo(() => `${!!map}${v.glow}${v.opacity < 1}${flat}`, [map, v.glow, v.opacity, flat]);
  return (
    <meshStandardMaterial
      key={key}
      color={v.glow && map ? "#000000" : color}
      map={v.glow ? null : map}
      emissive={v.glow ? color : "#000000"}
      emissiveMap={v.glow ? map : null}
      emissiveIntensity={v.glow ? (map ? 1 : 1.5) : 0}
      roughness={v.roughness}
      metalness={v.metalness}
      transparent={v.opacity < 1}
      opacity={v.opacity}
      depthWrite={v.opacity >= 0.95}
      flatShading={!!flat}
    />
  );
}
