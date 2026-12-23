import { use, useEffect, useState } from "react";
import * as THREE from "three";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import { LAY, type Surface } from "@backend/lib/studio3d/looks";
import { useEngine } from "./context";

/** 3D Studio · loads surfaces and skies, and the material that lays a surface on any shape in real metres. */

export interface SurfaceMaps {
  color: THREE.Texture;
  normal: THREE.Texture;
  arm: THREE.Texture;
  /** its average colour (linear), so an object's own colour can take its place */
  mean: THREE.Color;
}

const kept = new Map<string, Promise<unknown>>();
/** loaded once per page; null when a file is missing (the plain colour stays) */
function once<T>(key: string, load: () => Promise<T>): Promise<T | null> {
  const known = kept.get(key) as Promise<T | null> | undefined;
  if (known) return known;
  const p = load().catch(() => null);
  kept.set(key, p);
  return p;
}

const pictures = new THREE.TextureLoader();
async function picture(url: string, srgb: boolean) {
  const t = await pictures.loadAsync(url);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function meanOf(t: THREE.Texture): THREE.Color {
  const c = document.createElement("canvas");
  c.width = c.height = 16;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(t.image as HTMLImageElement, 0, 0, 16, 16);
  const px = g.getImageData(0, 0, 16, 16).data;
  const sum = new THREE.Color(0, 0, 0);
  const one = new THREE.Color();
  for (let i = 0; i < px.length; i += 4) sum.add(one.setRGB(px[i] / 255, px[i + 1] / 255, px[i + 2] / 255, THREE.SRGBColorSpace));
  return sum.multiplyScalar(4 / px.length);
}

const loadSurface = (files: Record<string, string>, s: Surface) => {
  const at = (k: string) => files[`look:${s}:${k}`];
  if (!at("color") || !at("normal") || !at("arm")) return null;
  return once(at("color"), async (): Promise<SurfaceMaps> => {
    const [color, normal, arm] = await Promise.all([picture(at("color"), true), picture(at("normal"), false), picture(at("arm"), false)]);
    return { color, normal, arm, mean: meanOf(color) };
  });
};

/** The editor shows the plain colour until it has loaded; a game waits for it, so nothing pops in. */
export function useSurfaceMaps(s: Surface | null): SurfaceMaps | null {
  const { files, editing } = useEngine();
  const p = s ? loadSurface(files, s) : null;
  const [got, setGot] = useState<{ p: Promise<unknown>; maps: SurfaceMaps | null } | null>(null);
  useEffect(() => {
    if (!editing || !p) return;
    let alive = true;
    void p.then((maps) => alive && setGot({ p, maps }));
    return () => {
      alive = false;
    };
  }, [editing, p]);
  if (!p) return null;
  if (!editing) return use(p);
  return got?.p === p ? got.maps : null;
}

// ───────────── the material ─────────────

const VERTEX = {
  head: /* glsl */ `
varying vec3 vAt; varying vec3 vFace; varying vec3 vRx; varying vec3 vRy; varying vec3 vRz;
`,
  body: /* glsl */ `
{ vec3 sx = modelMatrix[0].xyz, sy = modelMatrix[1].xyz, sz = modelMatrix[2].xyz;
  vec3 s = vec3(length(sx), length(sy), length(sz));
  vAt = position * s; vFace = normal / max(s, vec3(1e-5));
  mat3 v = mat3(viewMatrix);
  vRx = v * (sx / s.x); vRy = v * (sy / s.y); vRz = v * (sz / s.z); }
`,
};
const SURFACE_HEAD = /* glsl */ `
varying vec3 vAt; varying vec3 vFace; varying vec3 vRx; varying vec3 vRy; varying vec3 vRz;
uniform sampler2D uColor; uniform sampler2D uNormal; uniform sampler2D uArm;
uniform vec3 uMean; uniform float uTile; uniform float uTint; uniform float uRelief; uniform float uDeep; uniform float uContrast;
vec3 lWeight; vec2 lUx, lUy, lUz; vec3 lN;
vec4 lay(sampler2D t) {
  vec4 c = vec4(0.0);
  if (lWeight.x > 0.01) c += texture2D(t, lUx) * lWeight.x;
  if (lWeight.y > 0.01) c += texture2D(t, lUy) * lWeight.y;
  if (lWeight.z > 0.01) c += texture2D(t, lUz) * lWeight.z;
  return c;
}
`;
const SURFACE_COLOR = /* glsl */ `
lN = normalize(vFace);
lWeight = pow(abs(lN), vec3(8.0)); lWeight /= lWeight.x + lWeight.y + lWeight.z;
lUx = vec2(-sign(lN.x) * vAt.z, vAt.y) / uTile; lUy = vec2(vAt.x, -vAt.z) / uTile; lUz = vec2(sign(lN.z) * vAt.x, vAt.y) / uTile;
vec3 lPic = lay(uColor).rgb;
#ifdef FAR_TOO
  // a large area: a second, much larger tile breaks up the pattern
  vec3 lFar = (texture2D(uColor, lUz * 0.13).rgb * lWeight.z + texture2D(uColor, lUy * 0.13).rgb * (1.0 - lWeight.z)) / uMean;
  lPic *= mix(vec3(1.0), lFar, 0.6);
#endif
float lLum = dot(lPic, vec3(0.2126, 0.7152, 0.0722)) / dot(uMean, vec3(0.2126, 0.7152, 0.0722));
// leaves and grass are deeper than the colour people pick for them
vec3 lPick = mix(diffuseColor.rgb, pow(diffuseColor.rgb, vec3(1.25)) * vec3(0.72, 0.8, 0.5), uDeep * smoothstep(0.03, 0.2, dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))));
vec3 lOwn = lPick * mix(vec3(1.0), mix(lPic / uMean, vec3(lLum), 0.6), uContrast);
vec3 lArm = lay(uArm).rgb;
diffuseColor.rgb = mix(lPic, lOwn, uTint) * mix(1.0, lArm.r, 0.7 * uContrast);
`;
const SURFACE_NORMAL = /* glsl */ `
{ vec3 d = vec3(0.0); vec3 t;
  if (lWeight.x > 0.01) { t = texture2D(uNormal, lUx).xyz * 2.0 - 1.0; d += lWeight.x * (vec3(0.0, 0.0, -sign(lN.x)) * t.x + vec3(0.0, 1.0, 0.0) * t.y); }
  if (lWeight.y > 0.01) { t = texture2D(uNormal, lUy).xyz * 2.0 - 1.0; d += lWeight.y * (vec3(1.0, 0.0, 0.0) * t.x + vec3(0.0, 0.0, -1.0) * t.y); }
  if (lWeight.z > 0.01) { t = texture2D(uNormal, lUz).xyz * 2.0 - 1.0; d += lWeight.z * (vec3(sign(lN.z), 0.0, 0.0) * t.x + vec3(0.0, 1.0, 0.0) * t.y); }
  vec3 n = lN + d * uRelief;
  normal = normalize(vRx * n.x + vRy * n.y + vRz * n.z) * faceDirection; }
`;

/** Lays a surface on a shape from every side (no texture coordinates needed), the same size on small and large objects. */
export function surfaceMaterial(maps: SurfaceMaps, s: Surface, far: boolean): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial();
  const { metres, tint, relief, contrast } = LAY[s];
  m.defines = { ...m.defines, ...(far ? { FAR_TOO: "" } : {}) };
  m.customProgramCacheKey = () => `surface${far}`;
  m.onBeforeCompile = (p) => {
    Object.assign(p.uniforms, {
      uColor: { value: maps.color },
      uNormal: { value: maps.normal },
      uArm: { value: maps.arm },
      uMean: { value: maps.mean },
      uTile: { value: metres },
      uTint: { value: tint },
      uRelief: { value: relief },
      uContrast: { value: contrast },
      uDeep: { value: s === "grass" || s === "foliage" ? 1 : 0 },
    });
    p.vertexShader = VERTEX.head + p.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>\n${VERTEX.body}`);
    p.fragmentShader =
      SURFACE_HEAD +
      p.fragmentShader
        .replace("#include <map_fragment>", SURFACE_COLOR)
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = clamp(roughness * mix(1.0, lArm.g * 1.25, 0.8), 0.05, 1.0);")
        .replace("#include <normal_fragment_maps>", SURFACE_NORMAL);
  };
  return m;
}

/** Water: small waves that mirror the sky. `time` moves them. */
export function waterMaterial(time: { value: number }): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial();
  m.customProgramCacheKey = () => "water";
  m.onBeforeCompile = (p) => {
    p.uniforms.uTime = time;
    p.vertexShader = VERTEX.head + p.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>\n${VERTEX.body}`);
    p.fragmentShader =
      /* glsl */ `
varying vec3 vAt; varying vec3 vFace; varying vec3 vRx; varying vec3 vRy; varying vec3 vRz; uniform float uTime;
vec2 wave(vec2 p, vec2 d, float f, float v) { return d * cos(dot(p, d) * f + uTime * v) ; }
` +
      p.fragmentShader.replace(
        "#include <normal_fragment_maps>",
        /* glsl */ `
if (abs(normalize(vFace).y) > 0.7) {
  vec2 q = vAt.xz; q += 0.35 * vec2(sin(q.y * 1.7 + uTime * 0.6), sin(q.x * 1.3 - uTime * 0.5));
  vec2 g = wave(q, vec2(0.8, 0.6), 5.0, 1.6) + wave(q, vec2(-0.5, 0.87), 7.3, 2.0) * 0.7 + wave(q, vec2(0.2, -0.98), 12.0, 2.7) * 0.5 + wave(q, vec2(-0.95, -0.3), 17.0, 3.1) * 0.35;
  vec3 n = normalize(vec3(-g.x * 0.045, 1.0, -g.y * 0.045));
  normal = normalize(vRx * n.x + vRy * n.y + vRz * n.z);
}`,
      );
  };
  return m;
}

// ───────────── the sky ─────────────

export interface SkyMap {
  texture: THREE.DataTexture;
  /** the same with the sun's glare taken down: the sun itself is a light with shadows */
  light: THREE.DataTexture;
  /** where its sun (or moon) is: the angle around y and above the horizon, in radians */
  sun: { around: number; up: number };
  /** average brightness of its upper half */
  mean: number;
}

const loadSky = (url: string) =>
  once(url, async (): Promise<SkyMap> => {
    const loader = new HDRLoader();
    loader.setDataType(THREE.FloatType);
    const t = await loader.loadAsync(url);
    t.mapping = THREE.EquirectangularReflectionMapping;
    const { data, width: w, height: h } = t.image as unknown as { data: Float32Array; width: number; height: number };
    // three.js keeps the rows as in the file: the first is straight up
    let [best, at, sum, weight] = [-1, 0, 0, 0];
    for (let y = 0; y < h / 2; y++) {
      const area = Math.sin((Math.PI * (y + 0.5)) / h);
      for (let x = 0; x < w; x += 2) {
        const i = (y * w + x) * 4;
        const lum = data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722;
        if (lum > best) [best, at] = [lum, y * w + x];
        sum += Math.min(lum, 20) * area;
        weight += area;
      }
    }
    const mean = sum / weight;
    const soft = data.slice();
    const top = mean * 4;
    for (let i = 0; i < soft.length; i += 4) {
      const max = Math.max(soft[i], soft[i + 1], soft[i + 2]);
      if (max > top) for (let k = 0; k < 3; k++) soft[i + k] *= top / max;
    }
    const light = new THREE.DataTexture(soft, w, h, THREE.RGBAFormat, THREE.FloatType);
    light.mapping = THREE.EquirectangularReflectionMapping;
    light.flipY = t.flipY;
    light.minFilter = light.magFilter = THREE.LinearFilter;
    light.colorSpace = t.colorSpace;
    light.needsUpdate = true;
    const u = ((at % w) + 0.5) / w;
    return { texture: t, light, mean, sun: { around: (u - 0.5) * 2 * Math.PI, up: Math.PI / 2 - (Math.PI * (Math.floor(at / w) + 0.5)) / h } };
  });

export function useSky(sky: string): SkyMap | null {
  const { files, editing } = useEngine();
  const url = files[`sky:${sky}`];
  const p = url ? loadSky(url) : null;
  const [got, setGot] = useState<{ p: Promise<unknown>; map: SkyMap | null } | null>(null);
  useEffect(() => {
    if (!p) return;
    let alive = true;
    void p.then((map) => alive && setGot({ p, map }));
    return () => {
      alive = false;
    };
  }, [p]);
  if (!p) return null;
  if (!editing) return use(p);
  return got?.p === p ? got.map : null;
}
