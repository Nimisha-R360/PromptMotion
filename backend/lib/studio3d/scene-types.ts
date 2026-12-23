/**
 * 3D Studio · the scene a design describes. Shared by the server (validation, the agent) and the client (the editor),
 * so this file has no server-only code.
 *
 * Units and axes: metres; y is up; the ground is the plane y = 0 and the scene's centre is x = 0, z = 0.
 *
 * Format 2: a scene is a flat list of objects that form a tree through `parent`. An object is a transform plus
 * components (mesh, material, light, collider): what it has decides what it is, and new abilities are new components.
 *   - `position` is relative to the parent (the world, without one) and is the centre of the object's BASE (bottom
 *     face): an object standing on the ground has y = 0.
 *   - `rotation` is in degrees around x, y, z (applied in that order).
 *   - `scale` multiplies the object and everything in it. A mesh's own dimensions are its `size` in metres.
 * Format 1 (no tree, no components) is upgraded when it is read (ops.ts sceneFrom).
 */

import { groundOf, plantFile, plantOf, skyFile, surfaceFiles, surfaceOf } from "./looks";

/** basic solids, plus two light built-in plants (tree: round canopy, pine: cone canopy; `color` is the foliage) */
export const SHAPES = ["box", "sphere", "cylinder", "cone", "torus", "plane", "ramp", "tree", "pine"] as const;
export type Shape = (typeof SHAPES)[number];
/** the shapes that are closed solids, so they can be cut and joined */
export const SOLIDS = ["box", "sphere", "cylinder", "cone", "torus", "ramp"] as const satisfies readonly Shape[];
export type Solid = (typeof SOLIDS)[number];

/** what an object can be asked to be (the agent's and the Add menu's words); see `kindOf` */
export const OBJECT_KINDS = [...SHAPES, "asset", "group", "light"] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];

export const MATERIALS = ["matte", "glossy", "metal", "glass", "emissive", "wood", "concrete", "plaster", "brick", "stone", "tiles", "marble", "paving", "roof", "grass", "foliage", "soil", "fabric", "leather", "water", "plain"] as const;
export type MaterialKind = (typeof MATERIALS)[number];

export const LIGHTS = ["point", "spot", "directional"] as const;
export type LightKind = (typeof LIGHTS)[number];

export const SKIES = ["day", "sunset", "night", "overcast"] as const;
export type Sky = (typeof SKIES)[number];

export const CSG_OPS = ["join", "cut", "intersect"] as const;
export type CsgOp = (typeof CSG_OPS)[number];

export type Vec3 = [number, number, number];

/** One piece of a combined shape, placed relative to the combined object's base. */
export interface CsgPart {
  shape: Solid | "csg";
  size: Vec3;
  position: Vec3;
  rotation: Vec3;
  /** for shape "csg": a combined shape inside this one; its pieces fill `csgSize`, scaled to `size` */
  csg?: Csg;
  csgSize?: Vec3;
}
/** Solids joined, cut (the first minus the others) or intersected. Kept as its pieces, computed when drawn. */
export interface Csg {
  op: CsgOp;
  parts: CsgPart[];
}

export interface MeshComponent {
  shape: Shape | "model" | "csg";
  /** metres, before rotation: [width (x), height (y), depth (z)]. A model fits this box, keeping its proportions. */
  size: Vec3;
  /** shape "model": an id from the asset library, or "my-<media id>" for the user's own model */
  asset?: string;
  /** shape "csg"; its pieces fill `csgSize`, scaled to `size` */
  csg?: Csg;
  csgSize?: Vec3;
}

export interface MaterialComponent {
  preset: MaterialKind;
  /** CSS hex colour (#rrggbb); library models keep their own textures and ignore it */
  color: string;
  /** 0 (invisible) to 1; unset: the preset's */
  opacity?: number;
  /** 0 (mirror) to 1 (dull); unset: the preset's */
  roughness?: number;
  /** 0 to 1; unset: the preset's */
  metalness?: number;
  /** a picture or video of the user's (a media id) shown on the surface, repeated [across, up] */
  map?: { media: string; type: "image" | "video"; repeat: [number, number] };
}

export interface LightComponent {
  type: LightKind;
  color: string;
  /** brightness, 0 to 100 (about 1 = a candle, 10 = a room lamp, 60 = a floodlight) */
  intensity: number;
  /** metres the light reaches; 0 = no limit (point and spot) */
  distance: number;
  /** degrees from the middle to the edge of the cone (spot) */
  angle: number;
  castShadow: boolean;
}

/** How it moves in Play. Without one, an object with a collider stays where it is. */
export interface BodyComponent {
  /** dynamic: falls and is pushed; kinematic: moved only by behaviours, animation and scripts, and pushes others */
  type: "dynamic" | "kinematic";
  /** kg */
  mass: number;
  /** 0 (ice) to 2 (rubber) */
  friction: number;
  /** 0 (dead stop) to 1 (keeps bouncing) */
  bounce: number;
  /** stays upright instead of tumbling */
  upright: boolean;
}

export const JOINTS = ["hinge", "ball", "fixed"] as const;
/** Holds a dynamic object to another one (or to the world) at its own base. */
export interface JointComponent {
  type: (typeof JOINTS)[number];
  /** the object it hangs on; null: the world */
  to: string | null;
  /** hinge: the axis it turns around */
  axis: Axis;
  /** where the joint is, in metres from the object's base */
  anchor: Vec3;
}

export interface ScriptComponent {
  code: string;
  enabled: boolean;
}

/** A moment of an animation. What is left out stays as it is in the scene. */
export interface AnimationKey {
  t: number;
  position?: Vec3;
  rotation?: Vec3;
  scale?: Vec3;
}
export interface AnimationComponent {
  /** seconds */
  duration: number;
  repeat: "once" | "loop" | "pingpong";
  /** starts with the game (otherwise a script starts it) */
  autoplay: boolean;
  keys: AnimationKey[];
}

export const PARTICLES = ["fire", "smoke", "sparks", "snow", "magic", "fountain"] as const;
export type ParticlePreset = (typeof PARTICLES)[number];
export interface ParticlesComponent {
  preset: ParticlePreset;
  color: string;
  /** 0.1 to 5: how many */
  amount: number;
  /** 0.1 to 10: how large */
  size: number;
}

export interface AudioComponent {
  /** a sound of the user's (a media id) */
  media: string;
  volume: number;
  loop: boolean;
  /** plays when the game starts (otherwise a script or a behaviour plays it) */
  autoplay: boolean;
  /** metres it is heard from; 0: everywhere */
  distance: number;
}

/** A viewpoint: the walkthrough video goes through them in `order`. It looks along its own -z. */
export interface CameraComponent {
  fov: number;
  order: number;
}

export interface Components {
  mesh?: MeshComponent;
  material?: MaterialComponent;
  light?: LightComponent;
  /** present: it blocks the player and other bodies */
  collider?: Record<string, never>;
  /** present: it doesn't block, but notices what touches it */
  trigger?: Record<string, never>;
  body?: BodyComponent;
  joint?: JointComponent;
  behaviours?: Behaviour[];
  script?: ScriptComponent;
  animation?: AnimationComponent;
  particles?: ParticlesComponent;
  audio?: AudioComponent;
  camera?: CameraComponent;
}

// ───────────── ready-made behaviours ─────────────

export type Axis = "x" | "y" | "z";
/** One setting of a behaviour: what the inspector shows and what is accepted. */
export type Param =
  | { kind: "number"; label: string; default: number; min: number; max: number; unit?: string }
  | { kind: "choice"; label: string; default: string; options: readonly string[] }
  | { kind: "text"; label: string; default: string }
  | { kind: "vec3"; label: string; default: Vec3 };
export type ParamValue = number | string | Vec3;

const num = (label: string, d: number, min: number, max: number, unit?: string): Param => ({ kind: "number", label, default: d, min, max, unit });
const choice = (label: string, options: readonly string[]): Param => ({ kind: "choice", label, default: options[0], options });

/** What each behaviour does and its settings: drives the inspector, the checks, the runtime and the agent's guide. */
export const BEHAVIOURS = {
  spin: { label: "Spin", hint: "Turns all the time", params: { axis: choice("Around", ["y", "x", "z"]), speed: num("Speed", 90, -1440, 1440, "°/s") } },
  hover: { label: "Hover", hint: "Floats up and down", params: { height: num("Height", 0.3, 0, 50, "m"), seconds: num("Every", 2, 0.2, 60, "s") } },
  patrol: { label: "Move back and forth", hint: "A moving platform, a lift, a guard's round", params: { by: { kind: "vec3", label: "By", default: [4, 0, 0] } as Param, seconds: num("One way in", 3, 0.2, 120, "s") } },
  door: {
    label: "Door",
    hint: "Opens for the player and closes again",
    params: { opens: choice("Opens", ["near", "interact"]), style: choice("Style", ["swing", "swing away", "slide", "lift"]), angle: num("Swing", 95, -180, 180, "°"), seconds: num("Takes", 0.8, 0.1, 20, "s"), range: num("Within", 2.5, 0.5, 30, "m") },
  },
  seat: { label: "Seat", hint: "The player can sit down on it and stand up again", params: { height: num("Seat height", 0.45, 0.1, 2, "m") } },
  switch: { label: "On / off", hint: "The player switches its light or screen on and off", params: { starts: choice("Starts", ["on", "off"]), range: num("Within", 1.5, 0.5, 30, "m") } },
  collect: { label: "Collect", hint: "The player picks it up for points", params: { points: num("Points", 1, 0, 10000) } },
  chase: {
    label: "Chase the player",
    hint: "Finds its way around walls",
    params: { speed: num("Speed", 2.5, 0.1, 20, "m/s"), range: num("Notices within", 15, 1, 500, "m"), touch: choice("On touch", ["lose a life", "nothing"]) },
  },
  hazard: { label: "Danger", hint: "Touching it costs a life", params: {} },
  goal: { label: "Finish", hint: "Reaching it wins the game", params: { text: { kind: "text", label: "Message", default: "You made it!" } as Param, needs: num("Points needed", 0, 0, 100000) } },
  message: { label: "Message", hint: "Shows a text", params: { text: { kind: "text", label: "Text", default: "Hello!" } as Param, when: choice("When", ["near", "interact"]), range: num("Within", 3, 0.5, 100, "m") } },
  teleport: { label: "Teleport", hint: "Moves the player somewhere else", params: { to: { kind: "vec3", label: "To", default: [0, 0, 0] } as Param } },
  jumppad: { label: "Jump pad", hint: "Throws the player up", params: { speed: num("Speed", 12, 1, 60, "m/s") } },
} as const satisfies Record<string, { label: string; hint: string; params: Record<string, Param> }>;
export type BehaviourType = keyof typeof BEHAVIOURS;
export const BEHAVIOUR_TYPES = Object.keys(BEHAVIOURS) as BehaviourType[];
export interface Behaviour {
  type: BehaviourType;
  params: Record<string, ParamValue>;
}
export const paramsOf = (type: BehaviourType): Record<string, Param> => BEHAVIOURS[type].params;
export const newBehaviour = (type: BehaviourType): Behaviour => ({
  type,
  params: Object.fromEntries(Object.entries(paramsOf(type)).map(([k, p]) => [k, Array.isArray(p.default) ? ([...p.default] as Vec3) : p.default])),
});
/** the ones that notice the player by touch */
export const TOUCH_BEHAVIOURS: readonly BehaviourType[] = ["collect", "hazard", "goal", "teleport", "jumppad", "chase"];

// ───────────── the game ─────────────

export const PLAYERS = ["first", "third", "orbit"] as const;
export interface GameSettings {
  /** first person, third person, or no player at all: the visitor only looks around */
  player: (typeof PLAYERS)[number];
  /** where the player starts; null: just south of everything */
  start: Vec3 | null;
  /** degrees the player starts turned by (0: looking north, -z) */
  heading: number;
  speed: number;
  jump: number;
  gravity: number;
  lives: number;
  /** points that win the game; 0: points alone don't */
  targetScore: number;
  /** seconds; 0: no limit */
  timeLimit: number;
  /** shown before it starts */
  intro: string;
}
export const DEFAULT_GAME: GameSettings = { player: "first", start: null, heading: 0, speed: 4, jump: 5, gravity: 9.8, lives: 3, targetScore: 0, timeLimit: 0, intro: "" };

export const QUALITIES = ["low", "medium", "high"] as const;
export interface EffectSettings {
  quality: (typeof QUALITIES)[number];
  /** 0 to 2: glow around bright things */
  bloom: number;
  /** soft shadows in corners */
  ao: boolean;
  vignette: boolean;
  /** 2: made or upgraded since scenes look realistic (that turned the soft corner shadows on once) */
  look?: 2;
}
export const DEFAULT_EFFECTS: EffectSettings = { quality: "medium", bloom: 0, ao: true, vignette: false, look: 2 };

export interface SceneObject {
  /** short id, unique in the scene (the agent refers to objects by it) */
  id: string;
  name: string;
  /** the object it belongs to and moves with; null: the scene itself */
  parent: string | null;
  visible: boolean;
  /** can't be picked or moved in the view */
  locked: boolean;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  components: Components;
}

export interface SceneEnvironment {
  sky: Sky;
  groundColor: string;
  /** side of the square ground, metres */
  groundSize: number;
  fog: boolean;
}

export interface Scene {
  version: 2;
  environment: SceneEnvironment;
  game: GameSettings;
  effects: EffectSettings;
  objects: SceneObject[];
}

export const LIMITS = { objects: 1000, coord: 2000, size: 1000, scale: 100, groundSize: 4000, name: 60, depth: 12, csgParts: 40, csgDepth: 4, script: 20000, behaviours: 8, keys: 100, text: 300 } as const;

export const EMPTY_SCENE: Scene = {
  version: 2,
  environment: { sky: "day", groundColor: "#7a8b6f", groundSize: 200, fog: false },
  game: DEFAULT_GAME,
  effects: DEFAULT_EFFECTS,
  objects: [],
};

export const DEFAULT_MATERIAL: MaterialComponent = { preset: "matte", color: "#c8c8c8" };
export const DEFAULT_LIGHT: LightComponent = { type: "point", color: "#fff1d6", intensity: 10, distance: 0, angle: 35, castShadow: false };
export const DEFAULT_BODY: BodyComponent = { type: "dynamic", mass: 1, friction: 0.6, bounce: 0.1, upright: false };
export const DEFAULT_SIZE: Record<Shape, Vec3> = {
  box: [1, 1, 1],
  sphere: [1, 1, 1],
  cylinder: [1, 1, 1],
  cone: [1, 1, 1],
  torus: [1, 0.3, 1],
  plane: [4, 0.02, 4],
  ramp: [1, 1, 2],
  tree: [4, 6, 4],
  pine: [3, 8, 3],
};

/** What to call an object: its shape, "asset", "light", or "group" for one that only holds others. */
export function kindOf(o: Pick<SceneObject, "components">): ObjectKind | "csg" {
  const { mesh, light } = o.components;
  if (mesh) return mesh.shape === "model" ? "asset" : mesh.shape;
  return light ? "light" : "group";
}

/** Ids of the objects inside `id`, at any depth (not itself). */
export function descendants(objects: readonly SceneObject[], id: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const o of objects) if (o.parent) children.set(o.parent, [...(children.get(o.parent) ?? []), o.id]);
  const out = new Set<string>();
  const todo = [...(children.get(id) ?? [])];
  while (todo.length) {
    const next = todo.pop()!;
    if (out.has(next)) continue;
    out.add(next);
    todo.push(...(children.get(next) ?? []));
  }
  return out;
}

/** Of `ids`, the ones that aren't inside another of them (moving a parent already moves its children). */
export function topmost(objects: readonly SceneObject[], ids: Iterable<string>): string[] {
  const chosen = new Set(ids);
  const byId = new Map(objects.map((o) => [o.id, o]));
  return [...chosen].filter((id) => {
    for (let p = byId.get(id)?.parent, n = 0; p && n < LIMITS.objects; p = byId.get(p)?.parent, n++) if (chosen.has(p)) return false;
    return byId.has(id);
  });
}

/** An id that isn't taken, made from a name ("North wall" → "north-wall-1"). */
export function freshId(taken: Set<string>, base: string): string {
  const stem =
    base
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30) || "object";
  for (let n = 1; ; n++) if (!taken.has(`${stem}-${n}`)) return `${stem}-${n}`;
}

/** A model the user can place: from the free library, or their own (uploaded or made with AI). */
export interface AssetInfo {
  id: string;
  name: string;
  category: string;
  tags: string[];
  /** natural size in metres: width, height, depth */
  size: Vec3;
  /** URL of the model's glTF file */
  url: string;
  /** where it comes from, and its license */
  source: string;
  license: string;
  page: string;
}

/** A design, as the API returns it. */
export interface Design {
  id: string;
  title: string;
  scene: Scene;
  /** the newest saved version */
  version: number;
  /** goes up with every save, autosaves too: a save says which one it was made from */
  rev: number;
  createdAt: string;
  updatedAt: string;
}

export interface DesignVersion {
  version: number;
  note: string;
  objects: number;
  createdAt: string;
}

/** A finished build that anyone with the link can play: a copy of the scene as it was when it was published. */
export interface Build {
  token: string;
  title: string;
  /** the design's version it was made from */
  version: number;
  publishedAt: string;
}

/** What the player loads: the published scene and where its files are. */
export interface GameBundle {
  title: string;
  scene: Scene;
  /** a model's id, or a media id → its file */
  files: Record<string, string>;
}

/** The walkthrough video being made (or the last one). */
export interface VideoJob {
  status: "running" | "done" | "failed";
  /** 0 to 1 */
  progress: number;
  error: string | null;
  url: string | null;
  seconds: number;
  height: number;
  createdAt: string;
}

export interface DesignSummary {
  id: string;
  title: string;
  objects: number;
  updatedAt: string;
}

export interface DesignMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  /** what the agent's reply changed, and what it offers to make with AI (made only when the user confirms the cost) */
  meta: { applied?: number; skipped?: string[]; /** what the check put right, and what it still finds wrong */ fixed?: string[]; faults?: string[]; version?: number; proposals?: Proposal[] } | null;
  createdAt: string;
}

// ───────────── the user's media: uploads and what Kie.ai makes ─────────────

/**
 * What to make with AI:
 *   texture    a picture put on an object's surface
 *   model      a 3D object (a picture from the image model, turned into a model by Seed3D)
 *   video      a clip that plays on an object's surface
 *   cinematic  a clip that starts from the current camera view
 */
export const MAKE = ["texture", "model", "video", "cinematic"] as const;
export type Make = (typeof MAKE)[number];

/** Something the chat agent suggests making. */
export interface Proposal {
  make: Make;
  prompt: string;
  /** the object it is for (texture, video), or takes the place of (model) */
  target?: string;
}

export type MediaKind3d = "image" | "video" | "model" | "audio";
export interface Media {
  id: string;
  kind: MediaKind3d;
  /** how it came to be: an upload, or what was made */
  source: "upload" | Make;
  name: string;
  status: "running" | "done" | "failed";
  /** while running: what is happening now */
  stage: string | null;
  error: string | null;
  prompt: string | null;
  model: string | null;
  /** Kie credits: the estimate while running, then what was charged */
  credits: number | null;
  /** models: natural size in metres */
  size: Vec3 | null;
  bytes: number;
  url: string | null;
  /** the design it was made in, and the object it is for */
  designId: string | null;
  target: string | null;
  /** put into its design already */
  applied: boolean;
  createdAt: string;
}
export const MY_ASSET = "my-";

/** Every model and media id a scene uses (its files must come along with a build). */
/** The surfaces, sky and plants a scene is drawn with: [key, file in the library]. */
export function looksUsed(scene: Scene): [string, string][] {
  const out = new Map<string, string>([skyFile(scene.environment.sky), ...surfaceFiles(groundOf(scene.environment.groundColor))]);
  for (const o of scene.objects) {
    const { mesh, material = DEFAULT_MATERIAL } = o.components;
    if (!mesh || mesh.shape === "model") continue;
    const plant = plantOf(mesh.shape, o.name, material.color, o.id);
    if (plant) out.set(...plantFile(plant));
    const s = surfaceOf(material.preset, o.name, material.color, mesh.shape);
    if (s && s !== "water") for (const f of surfaceFiles(s)) out.set(...f);
  }
  return [...out];
}

export function filesUsed(scene: Scene): { assets: string[]; media: string[] } {
  const assets = new Set<string>();
  const media = new Set<string>();
  for (const { components: c } of scene.objects) {
    const a = c.mesh?.asset;
    if (a?.startsWith(MY_ASSET)) media.add(a.slice(MY_ASSET.length));
    else if (a) assets.add(a);
    if (c.material?.map) media.add(c.material.map.media);
    if (c.audio) media.add(c.audio.media);
  }
  return { assets: [...assets], media: [...media] };
}
