import type { MaterialKind, Shape } from "./scene-types";

/**
 * 3D Studio · realistic surfaces and skies: which there are, and where they come from (Poly Haven, CC0). Shared by the
 * server, the agent, the editor and the player, so there is no server-only code here.
 */

/** surface → Poly Haven texture */
export const SURFACE_SOURCES = {
  plaster: "painted_plaster_wall",
  wood: "oak_veneer_01",
  planks: "laminate_floor_02",
  deck: "wood_floor_deck",
  brick: "brick_wall_001",
  stone: "stone_brick_wall_001",
  concrete: "concrete_floor_02",
  tiles: "floor_tiles_02",
  marble: "marble_01",
  paving: "cobblestone_floor_01",
  roof: "clay_roof_tiles_02",
  grass: "grass_ground",
  foliage: "leafy_grass",
  soil: "gravel_ground_01",
  fabric: "rough_linen",
  leather: "leather_white",
} as const;
export type Surface = keyof typeof SURFACE_SOURCES;
export const SURFACES = Object.keys(SURFACE_SOURCES) as Surface[];

export const SKY_SOURCES = {
  day: "kloofendal_48d_partly_cloudy_puresky",
  sunset: "belfast_sunset_puresky",
  night: "qwantani_night_puresky",
  overcast: "kloofendal_overcast_puresky",
} as const;

/** the trees scripts/studio3d-bake-trees.ts grows: ez-tree's preset, a seed, how many of its leaves, and how much larger */
export const TREES = {
  "tree-1": { preset: "Oak Medium", seed: 11, leaves: 1.3, size: 1.5 },
  "tree-2": { preset: "Ash Medium", seed: 24, leaves: 1, size: 1.5 },
  "tree-3": { preset: "Aspen Medium", seed: 7, leaves: 1.8, size: 1.7, leaf: "ash" },
  "pine-1": { preset: "Pine Medium", seed: 13977, leaves: 1, size: 1.35 },
  "pine-2": { preset: "Pine Small", seed: 5, leaves: 1, size: 1.35 },
  "bush-1": { preset: "Bush 1", seed: 3, leaves: 1.2, size: 1.7 },
  "bush-2": { preset: "Bush 2", seed: 9, leaves: 2, size: 1.7 },
} as const;

/** how a surface is laid on an object: metres one tile covers, how far the object's own colour takes over (0 to 1), how strong the relief and the light and dark patches are */
export const LAY: Record<Surface, { metres: number; tint: number; relief: number; contrast: number }> = {
  plaster: { metres: 2.5, tint: 1, relief: 0.5, contrast: 0.6 },
  wood: { metres: 1.4, tint: 0.75, relief: 0.6, contrast: 1 },
  planks: { metres: 1.7, tint: 0.6, relief: 0.8, contrast: 1 },
  deck: { metres: 1.8, tint: 0.7, relief: 1, contrast: 1 },
  brick: { metres: 2.4, tint: 0.45, relief: 1, contrast: 1 },
  stone: { metres: 2.5, tint: 0.6, relief: 1, contrast: 1 },
  concrete: { metres: 2, tint: 0.9, relief: 0.4, contrast: 0.3 },
  tiles: { metres: 2.4, tint: 0.85, relief: 0.8, contrast: 0.7 },
  marble: { metres: 2.4, tint: 0.7, relief: 0.4, contrast: 0.8 },
  paving: { metres: 1.6, tint: 0.5, relief: 1, contrast: 1 },
  roof: { metres: 2.5, tint: 0.35, relief: 1, contrast: 1 },
  grass: { metres: 2.5, tint: 0.8, relief: 1, contrast: 1 },
  foliage: { metres: 1.2, tint: 1, relief: 1.2, contrast: 1 },
  soil: { metres: 2.5, tint: 0.5, relief: 1, contrast: 1 },
  fabric: { metres: 0.35, tint: 1, relief: 0.8, contrast: 1 },
  leather: { metres: 0.4, tint: 1, relief: 0.8, contrast: 1 },
};

const has = (name: string, words: RegExp) => words.test(name);
const BRICK = /brick/i;
const STONE = /stone|rock|fountain|pedestal|statue|castle|column|pillar/i;
const PATH = /path|paving|pavement|cobble|walkway|patio|plaza|courtyard floor|stepping/i;
const CLOTH = /sofa|couch|cushion|pillow|rug|carpet|curtain|blanket|duvet|mattress|bedding|armchair|seat|towel|ottoman/i;
const WOODEN = /wood|crate|table|desk|shelf|shelves|bookshelf|wardrobe|cabinet|nightstand|dresser|drawer|door|stool|bench|headboard|bed ?frame|counter|fence|beam|pergola|lounger/i;

/** hue 0-360, saturation and lightness 0-1 of #rrggbb */
export function hsl(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [hi, lo] = [Math.max(r, g, b), Math.min(r, g, b)];
  const d = hi - lo;
  const l = (hi + lo) / 2;
  if (!d) return [0, 0, l];
  const h = hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, d / (1 - Math.abs(2 * l - 1)), l];
}
const isGreen = ([h, s]: readonly number[]) => h > 65 && h < 170 && s > 0.08;
const isBrown = ([h, s, l]: readonly number[]) => h > 12 && h < 52 && s > 0.15 && l < 0.8;

/**
 * What an object is covered with: what its look says, made more exact by its name ("lawn", "front door"), so scenes made
 * before there were surfaces get them too. "water" is drawn, not a picture; null: a plain colour.
 */
export function surfaceOf(preset: MaterialKind, name: string, color: string, shape: Shape | "csg"): Surface | "water" | null {
  if (preset === "plain" || preset === "metal" || preset === "emissive") return null;
  if (has(name, /\bwater\b|\bpool\b|pond|\blake\b|\bsea\b|river/i) && !has(name, /deck|edge|border|tile|wall|ladder|coping|rim|surround|floor|lounger|light|chair/i) && (hsl(color)[0] > 160 && hsl(color)[0] < 250)) return "water";
  switch (preset) {
    case "glass":
      return null;
    case "wood":
      return has(name, /deck|pier|terrace|patio/i) ? "deck" : has(name, /floor|parquet|laminate/i) ? "planks" : "wood";
    case "concrete":
      return has(name, BRICK) ? "brick" : has(name, PATH) ? "paving" : has(name, /tile/i) ? "tiles" : has(name, STONE) ? "stone" : "concrete";
    case "glossy":
      return has(name, /marble|counter ?top|worktop/i) ? "marble" : has(name, /floor|tile/i) ? "tiles" : has(name, /leather/i) ? "leather" : null;
    case "matte": {
      const c = hsl(color);
      if (has(name, BRICK)) return "brick";
      if (has(name, /lawn|grass|meadow/i)) return "grass";
      if (has(name, /hedge|bush|shrub|foliage|topiary|leaves/i) && isGreen(c)) return "foliage";
      if (has(name, PATH)) return "paving";
      if (has(name, /soil|dirt|flower ?bed|gravel|\bsand\b/i)) return "soil";
      if (has(name, /leather/i)) return "leather";
      if (has(name, CLOTH)) return "fabric";
      if (has(name, /roof/i)) return shape === "ramp" ? "roof" : isBrown(c) ? "wood" : "concrete";
      if (has(name, WOODEN) && isBrown(c)) return "wood";
      if (has(name, /floor/i)) return isBrown(c) ? "planks" : "tiles";
      if (has(name, STONE)) return "stone";
      if (has(name, /\bwalls?\b(?! ?(art|clock|lamp|light|shelf|picture|hanging|decor))|ceiling|plaster|facade|chimney|house|villa|building|lintel/i)) return "plaster";
      return null;
    }
    default:
      return preset;
  }
}

/** What the ground is, from its colour. */
export function groundOf(color: string): Surface {
  const c = hsl(color);
  return isGreen(c) || (c[0] > 50 && c[0] < 170 && c[1] > 0.12) ? "grass" : c[1] < 0.12 ? "concrete" : "soil";
}

/** The baked plant that stands for a shape, or null. `seed`: any text, so each one looks different but always the same. */
export function plantOf(shape: string, name: string, color: string, seed: string): keyof typeof TREES | null {
  let n = 7;
  for (const ch of seed) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  if (shape === "tree") return (["tree-1", "tree-2", "tree-3"] as const)[n % 3];
  if (shape === "pine") return (["pine-1", "pine-2"] as const)[n % 2];
  if (shape === "sphere" && has(name, /bush|shrub|hedge|plant/i) && isGreen(hsl(color))) return (["bush-1", "bush-2"] as const)[n % 2];
  return null;
}

/** Where a look's files are inside the library, by the key the scene finds them with. */
export const surfaceFiles = (s: Surface): [string, string][] => (["color", "normal", "arm"] as const).map((k) => [`look:${s}:${k}`, `surfaces/${s}/${k}.jpg`]);
export const skyFile = (sky: string): [string, string] => [`sky:${sky}`, `skies/${sky}.hdr`];
export const plantFile = (id: string): [string, string] => [`plant:${id}`, `trees/${id}.glb`];
export const allLookFiles = (): [string, string][] => [...SURFACES.flatMap(surfaceFiles), ...Object.keys(SKY_SOURCES).map(skyFile), ...Object.keys(TREES).map(plantFile)];
