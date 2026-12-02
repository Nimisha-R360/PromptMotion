import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { getProject } from "@/lib/data/projects";
import { latestJob } from "@/lib/jobs";

export const runtime = "nodejs";

/** The project's running job (or its latest): lets a client that reconnects show progress and reload when it ends. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!(await getProject(id))) return apiError(404, "not_found", "Project not found");
  return NextResponse.json({ job: await latestJob(id) });
}
