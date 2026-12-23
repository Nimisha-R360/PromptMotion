import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { signedIn } from "@/lib/studio3d/http";
import { deleteMedia, mediaRow, toMedia, updateMedia } from "@/lib/studio3d/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Rename it, or note that it has been put into its design: `{ name?, applied? }`. */
export async function PATCH(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(req, async (user) => {
    if (!(await mediaRow(user.id, id))) return apiError(404, "not_found", "That file doesn't exist.");
    const b = (await req.json().catch(() => null)) as { name?: unknown; applied?: unknown } | null;
    const name = typeof b?.name === "string" ? b.name.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    const set = { ...(name ? { name } : {}), ...(b?.applied === true ? { applied: true } : {}) };
    if (!Object.keys(set).length) return apiError(400, "invalid_body", "Expected { name } or { applied: true }");
    await updateMedia(id, set);
    return NextResponse.json(toMedia((await mediaRow(user.id, id))!));
  });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(req, async (user) => {
    await deleteMedia(user.id, id);
    return new Response(null, { status: 204 });
  });
}
