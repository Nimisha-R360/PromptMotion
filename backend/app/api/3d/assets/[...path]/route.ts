import fs from "node:fs";
import { Readable } from "node:stream";
import { apiError } from "@/lib/api";
import { userFromRequest } from "@/lib/users";
import { assetFile } from "@/lib/studio3d/assets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ path: string[] }> };

/** A file of the 3D asset library: a model (.gltf / .bin) or one of its textures. Signed-in users only (cookie). */
export async function GET(req: Request, { params }: Ctx) {
  const { path } = await params;
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in to use 3D Studio.");
  const found = assetFile(path);
  if (!found) return apiError(404, "not_found", "No such asset file");
  const size = fs.statSync(found.file).size;
  return new Response(Readable.toWeb(fs.createReadStream(found.file)) as ReadableStream, {
    headers: { "content-type": found.type, "content-length": String(size), "cache-control": "private, max-age=86400" },
  });
}
