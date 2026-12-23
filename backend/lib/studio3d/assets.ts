import "server-only";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "@/lib/db";
import type { AssetInfo, Vec3 } from "./scene-types";

/**
 * 3D Studio · the curated free asset library: CC0 models downloaded by scripts/studio3d-fetch-assets.ts into
 * DATA_DIR/assets3d/ with an index.json. Read once per process (re-read when the file changes).
 */

export const ASSETS_DIR = path.join(DATA_DIR, "assets3d");
const INDEX = path.join(ASSETS_DIR, "index.json");

interface IndexEntry {
  id: string;
  name: string;
  source: string;
  license: string;
  page: string;
  category: string;
  tags: string[];
  size: Vec3;
  file: string;
}

let cache: { mtime: number; list: IndexEntry[]; byId: Map<string, IndexEntry> } | null = null;

function load() {
  let mtime = 0;
  try {
    mtime = fs.statSync(INDEX).mtimeMs;
  } catch {
    return (cache = { mtime: 0, list: [], byId: new Map() });
  }
  if (cache?.mtime === mtime) return cache;
  const list = (JSON.parse(fs.readFileSync(INDEX, "utf8")) as { assets: IndexEntry[] }).assets ?? [];
  return (cache = { mtime, list, byId: new Map(list.map((a) => [a.id, a])) });
}

const toInfo = (a: IndexEntry): AssetInfo => ({
  id: a.id,
  name: a.name,
  category: a.category,
  tags: a.tags,
  size: a.size,
  url: `/api/3d/assets/${a.file.split("/").map(encodeURIComponent).join("/")}`,
  source: a.source,
  license: a.license,
  page: a.page,
});

export const listAssets = (): AssetInfo[] => load().list.map(toInfo);
export const assetSize = (id: string): Vec3 | null => load().byId.get(id)?.size ?? null;
export const assetCategories = (): string[] => [...new Set(load().list.map((a) => a.category))].sort();

/** a library model's file and folder inside ASSETS_DIR (its textures are next to it) */
export const assetEntry = (id: string): { file: string; dir: string } | null => {
  const a = load().byId.get(id);
  return a ? { file: a.file, dir: path.dirname(a.file) } : null;
};

const words = (s: string) => s.toLowerCase().match(/[a-z]{3,}/g) ?? [];
const stem = (w: string) => w.replace(/(ies|es|s)$/, "");

/** what a place is furnished with, in the words of the models' names: "a villa" never says "sofa" */
const SITTING = "sofa armchair arm lounge coffee ottoman shelf bookshelf television console rug lamp chandelier picture potted vase pillows";
const SLEEPING = "bed nightstand drawer cabinet mirror lamp picture";
const EATING = "dining table chair stool chandelier bowl vase stove kettle pot pan";
const WORKING = "desk office chair laptop shelves lamp drawer";
const GARDEN = "shrub fern flower planter potted bench picnic outdoor rock stone boulder street lantern watering";
const PLACES: [RegExp, string][] = [
  [/\b(villa|house|home|apartment|flat|mansion|cottage|cabin|interior|furnish\w*|furniture)\b/i, `${SITTING} ${SLEEPING} ${EATING}`],
  [/\b(living|lounge|hall|lobby)\b/i, SITTING],
  [/\b(bed ?rooms?|hotel)\b/i, SLEEPING],
  [/\b(kitchen|dining|restaurant|caf[eé]|bar)\b/i, EATING],
  [/\b(office|study|class ?room|school|library)\b/i, WORKING],
  [/\b(villa|garden|park|yard|courtyard|terrace|patio|green\w*|landscap\w*|forest|nature|plants?)\b/i, GARDEN],
  [/\b(street|city|town|road)\b/i, "street bench hydrant trash utility"],
];
/** up to three models for each thing a place needs, a kind at a time so that none crowds out another */
function fitting(text: string): IndexEntry[] {
  const kinds = [...new Set(PLACES.flatMap(([place, things]) => (place.test(text) ? things.split(" ") : [])))];
  const lists = kinds.map((k) => load().list.filter((a) => words(a.name).map(stem).includes(stem(k))).slice(0, 3));
  return [0, 1, 2].flatMap((i) => lists.flatMap((l) => (l[i] ? [l[i]] : [])));
}

/**
 * Library assets that match a request's words (name, tags, category), best first, then those that fit the place it is about. Used to show the agent only the
 * assets that may be relevant, plus the ones already in the scene.
 */
export function searchAssets(text: string, limit = 40): AssetInfo[] {
  const want = new Set(words(text).map(stem));
  if (!want.size) return [];
  const scored = load()
    .list.map((a) => {
      const hay = [...words(a.name), ...a.tags.flatMap(words), ...words(a.category)].map(stem);
      let score = 0;
      for (const w of new Set(hay)) if (want.has(w)) score += words(a.name).map(stem).includes(w) ? 3 : 1;
      return { a, score };
    })
    .filter((x) => x.score > 0)
    .sort((x, y) => y.score - x.score);
  return [...new Set([...scored.slice(0, limit).map((x) => x.a), ...fitting(text)])].slice(0, limit).map(toInfo);
}

export const assetById = (id: string): AssetInfo | null => {
  const a = load().byId.get(id);
  return a ? toInfo(a) : null;
};

const TYPES: Record<string, string> = {
  ".gltf": "model/gltf+json",
  ".glb": "model/gltf-binary",
  ".bin": "application/octet-stream",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".hdr": "image/vnd.radiance",
};

/** A file of the library (a model or one of its textures), or null when the path isn't one. */
export function assetFile(parts: string[]): { file: string; type: string } | null {
  if (!parts.length || parts.some((p) => !p || p === "." || p === ".." || p.includes("\0"))) return null;
  const file = path.resolve(ASSETS_DIR, ...parts);
  if (!file.startsWith(ASSETS_DIR + path.sep) || path.basename(file) === "index.json") return null;
  const type = TYPES[path.extname(file).toLowerCase()];
  if (!type) return null;
  try {
    if (!fs.statSync(file).isFile()) return null;
  } catch {
    return null;
  }
  return { file, type };
}
