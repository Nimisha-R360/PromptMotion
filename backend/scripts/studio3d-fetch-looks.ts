/**
 * 3D Studio · realistic surfaces and skies: CC0 textures and HDR skies from Poly Haven (polyhaven.com, public API) into
 * DATA_DIR/assets3d/surfaces/<name>/{color,normal,arm}.jpg and DATA_DIR/assets3d/skies/<sky>.hdr. Without them the
 * scenes still work, with plain colours.
 *
 *   npx tsx scripts/studio3d-fetch-looks.ts
 *
 * Safe to re-run: files already there are kept.
 */
import fs from "node:fs";
import path from "node:path";
import { SKY_SOURCES, SURFACE_SOURCES } from "../lib/studio3d/looks";

const OUT = path.join(process.env.DATA_DIR ?? path.join(process.cwd(), "data"), "assets3d");
const API = "https://api.polyhaven.com";
const UA = { "user-agent": "prompt-motion-3d-studio-asset-fetch" };

type Files = Record<string, Record<string, Record<string, { url: string }>>>;
const files = async (id: string) => {
  const res = await fetch(`${API}/files/${id}`, { headers: UA, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${id}: HTTP ${res.status}`);
  return (await res.json()) as Files;
};
async function save(url: string | undefined, file: string) {
  if (!url) throw new Error(`no source for ${file}`);
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return;
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.part`, Buffer.from(await res.arrayBuffer()));
  fs.renameSync(`${file}.part`, file);
}

async function main() {
  const jobs = [
    ...Object.entries(SURFACE_SOURCES).map(([name, id]) => async () => {
      const f = await files(id);
      const dir = path.join(OUT, "surfaces", name);
      const color = f.Diffuse ?? Object.entries(f).find(([k]) => /^(diff|col)/i.test(k))?.[1];
      await save(color?.["1k"]?.jpg?.url, path.join(dir, "color.jpg"));
      await save(f.nor_gl?.["1k"]?.jpg?.url, path.join(dir, "normal.jpg"));
      await save(f.arm?.["1k"]?.jpg?.url, path.join(dir, "arm.jpg"));
      return name;
    }),
    ...Object.entries(SKY_SOURCES).map(([sky, id]) => async () => {
      await save((await files(id)).hdri?.["2k"]?.hdr?.url, path.join(OUT, "skies", `${sky}.hdr`));
      return `sky: ${sky}`;
    }),
  ];
  let failed = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let job = jobs.shift(); job; job = jobs.shift())
        await job().then(
          (n) => console.log(`  ✓ ${n}`),
          (e: Error) => (failed++, console.warn(`  ✗ ${e.message}`)),
        );
    }),
  );
  if (failed) process.exitCode = 1;
}

void main();
