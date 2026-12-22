import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { userFromRequest } from "@/lib/users";
import { DesignError, deleteDesign, getDesign, listMessages, renameDesign } from "@/lib/studio3d/designs";
import { blockedReason } from "@agents/moderation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One design with its chat. */
export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in to use 3D Studio.");
  const design = await getDesign(user.id, id);
  if (!design) return apiError(404, "not_found", "Design not found");
  return NextResponse.json({ design, messages: await listMessages(id) });
}

/** Rename: `{ title }`. */
export async function PATCH(req: Request, { params }: Ctx) {
  const { id } = await params;
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in to use 3D Studio.");
  const body = (await req.json().catch(() => null)) as { title?: unknown } | null;
  if (typeof body?.title !== "string") return apiError(400, "invalid_body", "Expected { title }");
  const blocked = await blockedReason(body.title, "request");
  if (blocked) return apiError(422, "content_blocked", blocked);
  try {
    const design = await renameDesign(user.id, id, body.title);
    return design ? NextResponse.json(design) : apiError(404, "not_found", "Design not found");
  } catch (e) {
    if (e instanceof DesignError) return apiError(e.status, e.code, e.message);
    throw e;
  }
}

/** Delete a design, its versions and its chat. */
export async function DELETE(req: Request, { params }: Ctx) {
  const { id } = await params;
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in to use 3D Studio.");
  if (!(await deleteDesign(user.id, id))) return apiError(404, "not_found", "Design not found");
  return new Response(null, { status: 204 });
}
