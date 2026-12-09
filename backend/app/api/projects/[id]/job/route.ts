import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { denyProject } from "@/lib/access";
import { getProject } from "@/lib/data/projects";
import { latestJob } from "@/lib/jobs";

export const runtime = "nodejs";

/** The project's running job (or its latest): lets a client that reconnects show progress and reload when it ends. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts)
  const denied = await denyProject(req, id);
  if (denied) return denied;
  if (!(await getProject(id))) return apiError(404, "not_found", "Project not found");
  return NextResponse.json({ job: await latestJob(id) });
}
