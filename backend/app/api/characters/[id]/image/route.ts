import fs from "node:fs";
import { apiError } from "@/lib/api";
import { characterImageFile } from "@/lib/characters";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** The character's reference image (PNG). */
export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  const file = await characterImageFile(id);
  if (!file) return apiError(404, "not_found", "Image not found");
  return new Response(await fs.promises.readFile(file), {
    headers: {
      "content-type": "image/png",
      "cache-control": "private, max-age=86400",
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
    },
  });
}
