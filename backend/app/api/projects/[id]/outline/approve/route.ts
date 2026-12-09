import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { denyProject } from "@/lib/access";
import { addMessage, getProject } from "@/lib/data/projects";
import { ActionError, approveOutline } from "@agents/actions";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts)
  const denied = await denyProject(req, id);
  if (denied) return denied;
  if (!(await getProject(id))) return apiError(404, "not_found", "Project not found");
  try {
    await approveOutline(id);
  } catch (e) {
    if (e instanceof ActionError) return apiError(409, "invalid_stage", e.message);
    throw e;
  }
  await addMessage(id, "user", "text", "Outline approved ✓");
  return NextResponse.json(await getProject(id));
}
