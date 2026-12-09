import fs from "node:fs";
import path from "node:path";
import { apiError } from "@/lib/api";
import { assetFile } from "@/lib/assets";
import { denyProjectView } from "@/lib/signed";

export const runtime = "nodejs";

/**
 * An uploaded image / video clip (thumbnails in the studio), or a background video streamed into the preview.
 * Answers byte ranges, so a video can jump to any moment without downloading the whole file first.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string; asset: string }> }) {
  const { id, asset } = await params;
  // the owner's session (cookie: the browser loads this by itself) or a signed view token (lib/signed.ts)
  const { denied } = await denyProjectView(req, id);
  if (denied) return denied;
  const row = await assetFile(id, asset.replace(/^asset:/, ""));
  if (!row) return apiError(404, "not_found", "Media not found");
  const headers = {
    "content-type": row.mime,
    "cache-control": "private, max-age=3600",
    "accept-ranges": "bytes",
    // a user's file must never run as part of the app, even when opened directly (e.g. an SVG uploaded before
    // SVGs were converted to PNG): no scripts, no requests, a sandboxed opaque origin, and no type sniffing
    "content-security-policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
    "x-content-type-options": "nosniff",
    "content-disposition": `inline; filename="${path.basename(row.file).replace(/[^\w.-]/g, "_")}"`,
  };
  const size = (await fs.promises.stat(row.file)).size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range")?.trim() ?? "");
  if (!range || (!range[1] && !range[2])) return new Response(await fs.promises.readFile(row.file), { headers: { ...headers, "content-length": String(size) } });

  // "bytes=500-999", "bytes=500-" (to the end) or "bytes=-500" (the last 500)
  let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  let end = range[1] && range[2] ? Number(range[2]) : size - 1;
  end = Math.min(end, size - 1);
  if (!(start <= end) || start >= size) return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
  start = Math.max(0, start);
  const length = end - start + 1;
  const buf = Buffer.alloc(length);
  const fh = await fs.promises.open(row.file, "r");
  try {
    await fh.read(buf, 0, length, start);
  } finally {
    await fh.close();
  }
  return new Response(buf, { status: 206, headers: { ...headers, "content-length": String(length), "content-range": `bytes ${start}-${end}/${size}` } });
}
