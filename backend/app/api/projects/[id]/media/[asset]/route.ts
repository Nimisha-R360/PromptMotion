import fs from "node:fs";
import path from "node:path";
import { apiError } from "@/lib/api";
import { assetFile } from "@/lib/assets";

export const runtime = "nodejs";

/** An uploaded image / video clip (thumbnails in the studio). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; asset: string }> }) {
  const { id, asset } = await params;
  const row = await assetFile(id, asset.replace(/^asset:/, ""));
  if (!row) return apiError(404, "not_found", "Media not found");
  return new Response(fs.readFileSync(row.file), {
    headers: {
      "content-type": row.mime,
      "cache-control": "private, max-age=3600",
      // a user's file must never run as part of the app, even when opened directly (e.g. an SVG uploaded before
      // SVGs were converted to PNG): no scripts, no requests, a sandboxed opaque origin, and no type sniffing
      "content-security-policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
      "x-content-type-options": "nosniff",
      "content-disposition": `inline; filename="${path.basename(row.file).replace(/[^\w.-]/g, "_")}"`,
    },
  });
}
