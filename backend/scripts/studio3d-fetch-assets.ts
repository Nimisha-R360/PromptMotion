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

/** picked by hand on top of the varied set: what homes, gardens and streets need, so scenes aren't built from boxes */
const WANTED = `ArmChair_01 ClassicConsole_01 ClassicNightstand_01 CoffeeTable_01 GothicBed_01 GothicCabinet_01 GothicCommode_01 GreenChair_01 Ottoman_01 Rockingchair_01 SchoolChair_01
SchoolDesk_01 Sofa_01 WoodenChair_01 WoodenTable_01 WoodenTable_02 WoodenTable_03 chinese_armchair chinese_commode coffee_table_round_01 dining_chair_02 dining_table drawer_cabinet gallinera_chair
gallinera_table industrial_coffee_table mid_century_lounge_chair modern_arm_chair_01 modern_coffee_table_01 modern_coffee_table_02 modern_wooden_cabinet modular_street_seating
outdoor_table_chair_set_01 painted_wooden_cabinet painted_wooden_cabinet_02 painted_wooden_chair_02 painted_wooden_sofa plastic_monobloc_chair_01 round_wooden_table_01 round_wooden_table_02
side_table_01 side_table_tall_01 small_wooden_table_01 sofa_02 sofa_03 steel_frame_shelves_01 vintage_cabinet_01 vintage_day_bed vintage_wooden_drawer_01 wooden_bookshelf_worn
wooden_display_shelves_01 wooden_picnic_table metal_office_desk metal_stool_01 Chandelier_01 Chandelier_02 Chandelier_03 desk_lamp_arm_01 industrial_wall_sconce street_lamp_01 street_lamp_02
Lantern_01 wooden_lantern_01 caged_hanging_light industrial_pipe_lamp antique_ceramic_vase_01 brass_candleholders brass_vase_01 brass_vase_02 chess_set concrete_cat_statue
fancy_picture_frame_02 garden_gnome hanging_picture_frame_02 horse_statue_01 lion_head mantel_clock_01 marble_bust_01 gothic_statue ornate_mirror_01 planter_box_01 planter_box_02 planter_box_03
potted_plant_01 potted_plant_02 potted_plant_04 throw_pillows_01 vintage_grandfather_clock_01 vintage_suitcase alarm_clock_01 book_encyclopedia_set_01 decorative_book_set_01 brass_pan_01
brass_pot_01 pot_enamel_01 metal_jug jug_01 wooden_bowl_01 wooden_bowl_02 bananas wine_bottles_01 vintage_electric_kettle wicker_basket_01 wicker_basket_02 wine_barrel_01 wooden_crate_01
wooden_crate_02 wooden_barrels_01 treasure_chest wooden_bucket_01 watering_can_metal_01 garden_sprinkler_01 cardboard_box_01 fire_hydrant metal_trash_can shrub_02 shrub_04 periwinkle_plant
flower_ursinia nettle_plant wild_rooibos_bush tree_stump_01 namaqualand_boulder_04 namaqualand_stones_01 rock_moss_set_01 stone_01 barrel_stove old_military_crate`.split(/\s+/);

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
  const ids = [...new Set([...pick(all, COUNT), ...WANTED.filter((id) => all[id])])];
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
