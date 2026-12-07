import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { deleteProjectAssets } from "@/lib/assets";
import { deleteProjectFromBin, getProject, restoreProjectFromBin } from "@/lib/data/projects";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** Restore a video from the Bin. */
export async function POST(_req: Request, { params }: Ctx) {
  const { id } = await params;
  if (!(await restoreProjectFromBin(id))) return apiError(404, "not_found", "That video isn't in the Bin anymore");
  return NextResponse.json(await getProject(id));
}

/** Delete a video in the Bin for good (its slides, chat history and uploaded media). */
export async function DELETE(_req: Request, { params }: Ctx) {
  const { id } = await params;
  if (!(await deleteProjectFromBin(id))) return apiError(404, "not_found", "That video isn't in the Bin anymore");
  deleteProjectAssets(id);
  return new Response(null, { status: 204 });
}
