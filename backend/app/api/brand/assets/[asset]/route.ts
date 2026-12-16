import { NextResponse } from "next/server";
import { z } from "zod";
import { blockedReason } from "@agents/moderation";
import { requireUser } from "@/lib/access";
import { apiError } from "@/lib/api";
import { brandAsset, noteBrandAsset, removeBrandAsset } from "@/lib/brand";
import { BRAND_LIMITS } from "@/lib/brand-types";
import { serveFile } from "@/lib/film/serve";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ asset: string }> };

/** a brand kit file: the logo, an app screen or a music track */
export async function GET(req: Request, { params }: Ctx) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const { asset } = await params;
  const a = await brandAsset(asset);
  if (!a) return apiError(404, "not_found", "Not in the brand kit.");
  const ext = a.mime.split("/")[1]?.replace("mpeg", "mp3") ?? "bin";
  return serveFile(req, a.file, a.mime, `${a.kind}-${asset}.${ext}`);
}

const Body = z.object({ note: z.string().trim().min(1).max(BRAND_LIMITS.note) });

/** what an app screen shows, or a track's name */
export async function PATCH(req: Request, { params }: Ctx) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const { asset } = await params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  const blocked = await blockedReason(parsed.data.note, "request");
  if (blocked) return apiError(422, "content_blocked", blocked);
  const kit = await noteBrandAsset(asset, parsed.data.note);
  if (!kit) return apiError(404, "not_found", "Not in the brand kit.");
  return NextResponse.json(kit);
}

export async function DELETE(req: Request, { params }: Ctx) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const { asset } = await params;
  const kit = await removeBrandAsset(asset);
  if (!kit) return apiError(404, "not_found", "Not in the brand kit.");
  return NextResponse.json(kit);
}
