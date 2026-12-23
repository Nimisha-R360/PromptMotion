/**
 * 3D Studio · realistic trees and bushes: grown with ez-tree (MIT) in a hidden Chrome, and written as compact .glb files
 * to DATA_DIR/assets3d/trees/. Without them, scenes show the simple built-in trees.
 *
 *   npx tsx scripts/studio3d-bake-trees.ts
 */
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, prune, textureCompress, weld } from "@gltf-transform/functions";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { TREES } from "../lib/studio3d/looks";

const ROOT = process.cwd();
const OUT = path.join(process.env.DATA_DIR ?? path.join(ROOT, "data"), "assets3d", "trees");
const THREE_DIR = path.join(ROOT, "..", "client", "node_modules", "three");
const EZ = path.join(ROOT, "node_modules", "@dgreenheck", "ez-tree", "build", "ez-tree.es.js");
const CHROME = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => p && fs.existsSync(p));

const PAGE = `<!doctype html><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/":"/three/"}}</script>
<script type="module">
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { Tree } from "/ez.js";
window.bake = async ({ preset, seed, leaves, size, leaf: kind }) => {
  const t = new Tree();
  t.loadPreset(preset);
  t.options.seed = seed;
  if (kind) t.options.leaves.type = kind;
  t.options.leaves.count = Math.max(1, Math.round(t.options.leaves.count * leaves));
  t.options.leaves.size *= size;
  t.generate();
  const maps = [];
  const root = new THREE.Group();
  for (const [mesh, leaf] of [[t.branchesMesh, false], [t.leavesMesh, true]]) {
    const { map } = mesh.material;
    if (map) maps.push(map);
    const g = mesh.geometry.clone();
    const m = new THREE.MeshStandardMaterial({ name: leaf ? "leaves" : "bark", color: mesh.material.color, map, normalMap: leaf ? null : mesh.material.normalMap, roughness: leaf ? 0.8 : 1, metalness: 0, side: leaf ? THREE.DoubleSide : THREE.FrontSide, alphaTest: leaf ? 0.25 : 0 });
    if (m.normalMap) maps.push(m.normalMap);
    root.add(new THREE.Mesh(g, m));
  }
  for (let i = 0; i < 200 && maps.some((m) => !m.image?.complete && !m.image?.width); i++) await new Promise((r) => setTimeout(r, 50));
  const out = await new GLTFExporter().parseAsync(root, { binary: true });
  let s = "";
  const b = new Uint8Array(out);
  for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768));
  return btoa(s);
};
window.ready = true;
</script>`;

async function main() {
  if (!CHROME) throw new Error("Chrome isn't installed (or set CHROME_PATH).");
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url ?? "/").split("?")[0]);
    if (url === "/") return res.setHeader("content-type", "text/html").end(PAGE);
    const file = url === "/ez.js" ? EZ : path.join(THREE_DIR, path.normalize(url.replace(/^\/three/, "/")));
    if ((file !== EZ && !file.startsWith(THREE_DIR + path.sep)) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.setHeader("content-type", "text/javascript").end(fs.readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage();
    page.on("pageerror", (e) => console.error("  page:", e));
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    await page.waitForFunction("window.ready", { timeout: 30_000 });
    fs.mkdirSync(OUT, { recursive: true });
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
    for (const [name, grow] of Object.entries(TREES)) {
      const b64 = (await page.evaluate((g) => (window as unknown as { bake: (g: unknown) => Promise<string> }).bake(g), grow)) as string;
      const doc = await io.readBinary(Buffer.from(b64, "base64"));
      await doc.transform(dedup(), weld(), prune(), textureCompress({ encoder: sharp, targetFormat: "webp", resize: [512, 512] }));
      const glb = await io.writeBinary(doc);
      fs.writeFileSync(path.join(OUT, `${name}.glb`), glb);
      const tris = doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives()).reduce((n, p) => n + (p.getIndices()?.getCount() ?? 0) / 3, 0);
      console.log(`  ✓ ${name}  ${Math.round(tris)} triangles, ${(glb.length / 1024).toFixed(0)} KB`);
    }
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
