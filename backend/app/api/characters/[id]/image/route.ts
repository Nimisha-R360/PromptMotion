import fs from "node:fs";
import { apiError } from "@/lib/api";
import { characterImageFile } from "@/lib/characters";
import { requireUser } from "@/lib/access";
import { one } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** The character's reference image (PNG), for its owner only (session cookie: loaded as an <img>). */
export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  if (!(await one(`SELECT 1 FROM characters WHERE id = $1 AND user_id = $2`, [id, user.id]))) return apiError(404, "not_found", "Image not found");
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
