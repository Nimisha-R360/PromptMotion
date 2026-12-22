/**
 * 3D Studio · curated free asset set: downloads a varied selection of CC0 models from Poly Haven (polyhaven.com,
 * public API) into DATA_DIR/assets3d/, and writes DATA_DIR/assets3d/index.json, which the 3D Studio agent searches.
 *
 *   npx tsx scripts/studio3d-fetch-assets.ts [count=150]
 *
 * - glTF at 1k textures (small enough to load in a browser).
 * - Each model's real size (metres, glTF is Y-up) is measured from its own geometry, so the agent can place and
 *   scale it sensibly.
 * - Safe to re-run: models already downloaded are kept, the index is rebuilt.
 */
import fs from "node:fs";
import path from "node:path";

const DATA_DIR = process.env.DATA_DIR ?? path.join(process.cwd(), "data");
const OUT = path.join(DATA_DIR, "assets3d");
const API = "https://api.polyhaven.com";
const UA = { "user-agent": "prompt-motion-3d-studio-asset-fetch" };
const COUNT = Number(process.argv[2] ?? 150);
/** skip very heavy models (slow in a browser) */
const MAX_POLYS = 120_000;
/** skip downloads bigger than this (all files of one model) */
const MAX_BYTES = 25 * 1024 * 1024;

interface PhAsset {
  name: string;
  categories: string[];
  tags: string[];
  polycount?: number;
}
interface PhFile {
  url: string;
  size: number;
  include?: Record<string, { url: string; size: number }>;
}
export interface Asset3d {
  id: string;
  name: string;
  source: "polyhaven";
  license: "CC0";
  page: string;
  category: string;
  tags: string[];
  /** width (x), height (y), depth (z) in metres */
  size: [number, number, number];
  /** the glTF file, relative to DATA_DIR/assets3d */
  file: string;
}

async function getJson<T>(url: string): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as T;
    } catch (e) {
      if (attempt >= 3) throw new Error(`${url}: ${(e as Error).message}`);
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

async function download(url: string, file: string) {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.part`, Buffer.from(await res.arrayBuffer()));
      fs.renameSync(`${file}.part`, file);
      return;
    } catch (e) {
      if (attempt >= 3) throw new Error(`${url}: ${(e as Error).message}`);
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

// ───────────── glTF bounds (no dependencies) ─────────────

type M4 = number[]; // column-major, like glTF
const IDENTITY: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a: M4, b: M4): M4 {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
function trs(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]): M4 {
  const [x, y, z, w] = q;
  return [
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
    2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}
const apply = (m: M4, p: number[]) => [0, 1, 2].map((i) => m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i]);

interface Gltf {
  scene?: number;
  scenes?: { nodes: number[] }[];
  nodes: { children?: number[]; mesh?: number; matrix?: M4; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes: { primitives: { attributes: { POSITION?: number } }[] }[];
  accessors: { min?: number[]; max?: number[] }[];
}

/** [width, height, depth] in metres of a glTF's default scene, from its accessors' min / max. */
export function gltfSize(g: Gltf): [number, number, number] | null {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  const visit = (i: number, parent: M4) => {
    const n = g.nodes[i];
    const m = mul(parent, n.matrix ?? trs(n.translation, n.rotation, n.scale));
    if (n.mesh != null)
      for (const p of g.meshes[n.mesh].primitives) {
        const a = p.attributes.POSITION != null ? g.accessors[p.attributes.POSITION] : null;
        if (!a?.min || !a.max) continue;
        for (let c = 0; c < 8; c++) {
          const corner = [c & 1 ? a.max[0] : a.min[0], c & 2 ? a.max[1] : a.min[1], c & 4 ? a.max[2] : a.min[2]];
          apply(m, corner).forEach((v, k) => ((lo[k] = Math.min(lo[k], v)), (hi[k] = Math.max(hi[k], v))));
        }
      }
    n.children?.forEach((c) => visit(c, m));
  };
  const roots = g.scenes?.[g.scene ?? 0]?.nodes ?? g.nodes.map((_, i) => i);
  roots.forEach((r) => visit(r, IDENTITY));
  if (!Number.isFinite(lo[0])) return null;
  return [0, 1, 2].map((k) => Math.round((hi[k] - lo[k]) * 1000) / 1000) as [number, number, number];
}

// ───────────── selection ─────────────

/** a varied set: round-robin over categories, lighter models first */
function pick(all: Record<string, PhAsset>, count: number): string[] {
  const groups = new Map<string, string[]>();
  for (const [id, a] of Object.entries(all)) {
    if ((a.polycount ?? 0) > MAX_POLYS) continue;
    const cat = a.categories.find((c) => !c.startsWith("collection")) ?? "props";
    groups.set(cat, [...(groups.get(cat) ?? []), id]);
  }
  for (const ids of groups.values()) ids.sort((x, y) => (all[x].polycount ?? 0) - (all[y].polycount ?? 0));
  const out: string[] = [];
  const cats = [...groups.keys()].sort();
  for (let round = 0; out.length < count; round++) {
    let added = false;
    for (const c of cats) {
      const id = groups.get(c)![round];
      if (id && out.length < count) {
        out.push(id);
        added = true;
      }
    }
    if (!added) break;
  }
  return out;
}

async function main() {
  const all = await getJson<Record<string, PhAsset>>(`${API}/assets?type=models`);
  const ids = pick(all, COUNT);
  console.log(`Poly Haven: ${Object.keys(all).length} models, picked ${ids.length}`);
  const index: Asset3d[] = [];
  let next = 0;
  let bytes = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      const a = all[id];
      try {
        const files = await getJson<{ gltf?: Record<string, { gltf: PhFile }> }>(`${API}/files/${id}`);
        const g = files.gltf?.["1k"]?.gltf;
        if (!g) throw new Error("no 1k glTF");
        const total = g.size + Object.values(g.include ?? {}).reduce((s, f) => s + f.size, 0);
        if (total > MAX_BYTES) throw new Error(`too big (${(total / 1e6).toFixed(1)} MB)`);
        const dir = path.join(OUT, "polyhaven", id);
        const main = path.join(dir, path.basename(new URL(g.url).pathname));
        await download(g.url, main);
        for (const [rel, f] of Object.entries(g.include ?? {})) {
          const target = path.resolve(dir, rel);
          if (!target.startsWith(dir + path.sep)) throw new Error(`unsafe path ${rel}`);
          await download(f.url, target);
        }
        const size = gltfSize(JSON.parse(fs.readFileSync(main, "utf8")) as Gltf);
        if (!size || size.some((v) => !(v > 0))) throw new Error("could not measure its size");
        bytes += total;
        index.push({
          id: `ph-${id}`,
          name: a.name,
          source: "polyhaven",
          license: "CC0",
          page: `https://polyhaven.com/a/${id}`,
          category: a.categories.find((c) => !c.startsWith("collection")) ?? "props",
          tags: [...new Set([...a.tags, ...a.categories.filter((c) => !c.startsWith("collection"))])].slice(0, 12),
          size,
          file: path.relative(OUT, main).split(path.sep).join("/"),
        });
        console.log(`  ✓ ${id}  ${size.join(" × ")} m`);
      } catch (e) {
        console.warn(`  ✗ ${id}: ${(e as Error).message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  index.sort((x, y) => x.category.localeCompare(y.category) || x.name.localeCompare(y.name));
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ generatedAt: new Date().toISOString(), assets: index }, null, 1));
  console.log(`Done: ${index.length} models, ${(bytes / 1e6).toFixed(0)} MB → ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
