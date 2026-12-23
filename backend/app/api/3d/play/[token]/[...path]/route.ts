import path from "node:path";
import { apiError } from "@/lib/api";
import { serveFile } from "@/lib/film/serve";
import { playFile } from "@/lib/studio3d/build";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string; path: string[] }> };
const TYPES: Record<string, string> = {
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".bin": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".hdr": "image/vnd.radiance",
};

/** A file a published build uses (public, like the build). */
export async function GET(req: Request, { params }: Ctx) {
  const p = await params;
  const file = await playFile(p.token, p.path.map(decodeURIComponent));
  const type = file && TYPES[path.extname(file).toLowerCase()];
  return file && type ? serveFile(req, file, type, path.basename(file)) : apiError(404, "not_found", "No such file.");
}
