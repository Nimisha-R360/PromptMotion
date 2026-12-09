import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { deleteProjectAssets } from "@/lib/assets";
import { deleteProjectFromBin, getProject, restoreProjectFromBin } from "@/lib/data/projects";
import { requireUser } from "@/lib/access";
import { one } from "@/lib/db";

/** null when the video in the Bin is this user's; else the error response */
async function denyBin(req: Request, id: string): Promise<Response | null> {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const row = await one<{ user_id: string | null }>(`SELECT user_id FROM projects WHERE id = $1 AND deleted_at IS NOT NULL`, [id]);
  return row && row.user_id === user.id ? null : apiError(404, "not_found", "That video isn't in the Bin anymore");
}

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** Restore a video from the Bin. */
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  const denied = await denyBin(req, id);
  if (denied) return denied;
  if (!(await restoreProjectFromBin(id))) return apiError(404, "not_found", "That video isn't in the Bin anymore");
  return NextResponse.json(await getProject(id));
}

/** Delete a video in the Bin for good (its slides, chat history and uploaded media). */
export async function DELETE(req: Request, { params }: Ctx) {
  const { id } = await params;
  const denied = await denyBin(req, id);
  if (denied) return denied;
  if (!(await deleteProjectFromBin(id))) return apiError(404, "not_found", "That video isn't in the Bin anymore");
  deleteProjectAssets(id);
  return new Response(null, { status: 204 });
}
