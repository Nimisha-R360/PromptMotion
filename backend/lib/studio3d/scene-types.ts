/**
 * 3D Studio · the scene a design describes. Shared by the server (validation, the agent) and the client (the 3D view),
 * so this file has no server-only code.
 *
 * Units and axes: metres; y is up; the ground is the plane y = 0 and the scene's centre is x = 0, z = 0.
 * An object's `position` is the centre of its BASE (bottom face): an object standing on the ground has y = 0.
 * `rotation` is in degrees around x, y, z. `size` is [width (x), height (y), depth (z)] before rotation.
 */

/** basic solids, plus two light built-in plants (tree: round canopy, pine: cone canopy; `color` is the foliage) */
export const SHAPES = ["box", "sphere", "cylinder", "cone", "torus", "plane", "ramp", "tree", "pine"] as const;
export type Shape = (typeof SHAPES)[number];
export const OBJECT_KINDS = [...SHAPES, "asset"] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];

export const MATERIALS = ["matte", "glossy", "metal", "glass", "emissive", "wood", "concrete"] as const;
export type MaterialKind = (typeof MATERIALS)[number];

export const SKIES = ["day", "sunset", "night", "overcast"] as const;
export type Sky = (typeof SKIES)[number];

export type Vec3 = [number, number, number];

export interface SceneObject {
  /** short id, unique in the scene (the agent refers to objects by it) */
  id: string;
  name: string;
  kind: ObjectKind;
  /** for kind "asset": an asset id from the 3D asset library */
  asset?: string;
  position: Vec3;
  rotation: Vec3;
  /** metres; an asset is scaled to fit this box (keeping its proportions) */
  size: Vec3;
  /** CSS hex colour (#rrggbb); ignored by assets, which keep their own textures */
  color: string;
  material: MaterialKind;
  /** whether a walking visitor collides with it (first-person view) */
  solid: boolean;
}

export interface SceneEnvironment {
  sky: Sky;
  groundColor: string;
  /** side of the square ground, metres */
  groundSize: number;
  fog: boolean;
}

export interface Scene {
  version: 1;
  environment: SceneEnvironment;
  objects: SceneObject[];
}

export const LIMITS = { objects: 400, coord: 2000, size: 1000, groundSize: 4000, name: 60 } as const;

export const EMPTY_SCENE: Scene = {
  version: 1,
  environment: { sky: "day", groundColor: "#7a8b6f", groundSize: 200, fog: false },
  objects: [],
};

/** One entry of the 3D asset library (DATA_DIR/assets3d/index.json), as the client sees it. */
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
  version: number;
  createdAt: string;
  updatedAt: string;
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
  /** what the agent's reply changed */
  meta: { applied?: number; skipped?: string[]; version?: number } | null;
  createdAt: string;
}
