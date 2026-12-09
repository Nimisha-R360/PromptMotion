import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { denyProject } from "@/lib/access";
import { getProject } from "@/lib/data/projects";
import { cancelJob } from "@/lib/jobs";

export const runtime = "nodejs";

/** Stop: ask the running job to stop (its model calls are cancelled and nothing more is saved). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts)
  const denied = await denyProject(req, id);
  if (denied) return denied;
  if (!(await getProject(id))) return apiError(404, "not_found", "Project not found");
  return NextResponse.json({ cancelled: await cancelJob(id) });
}
