import "server-only";
import { Logger, NodeIO, getBounds, type Document } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, meshopt, prune, textureCompress, weld } from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import sharp from "sharp";
import { FileRejected } from "@/lib/file-check";
import type { Vec3 } from "./scene-types";

/**
 * 3D Studio · a user's (or Seed3D's) .glb: opened to check that it is one, then made smaller for the browser: textures
 * to WebP of at most 2048 px, geometry compressed with meshopt.
 */

const MAX_TRIANGLES = 3_000_000;
const MAX_TEXTURE = 2048;

export const isGlb = (b: Buffer) => b.length > 20 && b.toString("latin1", 0, 4) === "glTF";

export async function prepareGlb(data: Buffer): Promise<{ data: Buffer; size: Vec3 }> {
  if (!isGlb(data)) throw new FileRejected("it isn't a .glb model");
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder });
  let doc: Document;
  try {
    doc = await io.readBinary(new Uint8Array(data));
  } catch (e) {
    const why = (e as Error).message;
    if (/draco/i.test(why)) throw new FileRejected("it uses Draco compression, which isn't supported: export it again without compression");
    throw new FileRejected("the model can't be opened (it may be damaged, or point to files that aren't in it)");
  }
  doc.setLogger(new Logger(Logger.Verbosity.ERROR));
  const root = doc.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  let triangles = 0;
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) triangles += (p.getIndices()?.getCount() ?? p.getAttribute("POSITION")?.getCount() ?? 0) / 3;
  if (!scene || !triangles) throw new FileRejected("there is nothing to see in the model");
  if (triangles > MAX_TRIANGLES) throw new FileRejected(`the model is too detailed (${Math.round(triangles / 1e6)} million triangles; at most ${MAX_TRIANGLES / 1e6} million)`);
  const { min, max } = getBounds(scene);
  let size = max.map((v, i) => Math.max(v - min[i], 0.01)) as Vec3;
  if (!size.every(Number.isFinite)) throw new FileRejected("the model has broken geometry");
  // a model in centimetres or without a sensible unit: one metre on its longest side (the user scales it from there)
  const longest = Math.max(...size);
  if (longest > 500 || longest < 0.02) size = size.map((v) => Math.max(v / longest, 0.01)) as Vec3;

  await doc.transform(dedup(), prune(), weld(), textureCompress({ encoder: sharp, targetFormat: "webp", resize: [MAX_TEXTURE, MAX_TEXTURE] }), meshopt({ encoder: MeshoptEncoder, level: "medium" }));
  return { data: Buffer.from(await io.writeBinary(doc)), size: size.map((v) => Math.round(v * 1000) / 1000) as Vec3 };
}
