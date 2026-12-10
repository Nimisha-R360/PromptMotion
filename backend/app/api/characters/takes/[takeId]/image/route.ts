import fs from "node:fs";
import { apiError } from "@/lib/api";
import { requireUser } from "@/lib/access";
import { takeImageFile } from "@/lib/character-versions";
import { one } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ takeId: string }> };

/** A generated take's picture (PNG), for the user who made it (session cookie: loaded as an <img>). */
export async function GET(req: Request, { params }: Ctx) {
  const { takeId } = await params;
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  if (!(await one(`SELECT 1 FROM character_takes WHERE id = $1 AND user_id = $2`, [takeId, user.id]))) return apiError(404, "not_found", "Image not found");
  const file = await takeImageFile(takeId);
  if (!file) return apiError(404, "not_found", "That take has expired: generate again.");
  return new Response(await fs.promises.readFile(file), {
    headers: {
      "content-type": "image/png",
      "cache-control": "private, max-age=86400",
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
    },
  });
}
