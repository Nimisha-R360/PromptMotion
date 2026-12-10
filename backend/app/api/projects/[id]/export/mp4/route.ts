import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { denyProject } from "@/lib/access";
import { getProject } from "@/lib/data/projects";
import { serveFile } from "@/lib/film/serve";
import { Mp4Busy, mp4File, mp4Job, startMp4, stopMp4 } from "@/lib/mp4/export-job";

export const runtime = "nodejs";

/**
 * The project as one MP4 (lib/mp4/export-job.ts): slides and AI film shots, with their voiceovers, narration and
 * the clips' own sound.
 *   POST   { draft? }   start recording (approved slides; draft: every designed one) → the job
 *   GET                 the job (null: none) · ?download=1 the finished MP4
 *   DELETE              stop it
 */
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const denied = await denyProject(req, id);
  if (denied) return denied;
  if (new URL(req.url).searchParams.has("download")) {
    const f = mp4File(id);
    if (!f) return apiError(404, "not_found", "No finished MP4: record it first.");
    return serveFile(req, f.file, "video/mp4", f.name, true);
  }
  return NextResponse.json({ job: mp4Job(id) });
}

export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  const denied = await denyProject(req, id);
  if (denied) return denied;
  const project = await getProject(id);
  if (!project) return apiError(404, "not_found", "Project not found");
  const body = z.object({ draft: z.boolean().optional() }).safeParse(await req.json().catch(() => ({})));
  const draft = !!(body.success && body.data.draft);
  const count = project.slides.filter((s) => s.spec && (draft || s.status === "approved")).length;
  if (!count) return apiError(409, "nothing_to_export", draft ? "No slides designed yet" : "Approve at least one slide (or record the draft)");
  try {
    return NextResponse.json({ job: await startMp4(id, project.title, draft) }, { status: 202 });
  } catch (e) {
    if (e instanceof Mp4Busy) return apiError(409, "busy", e.message);
    throw e;
  }
}

export async function DELETE(req: Request, { params }: Ctx) {
  const { id } = await params;
  const denied = await denyProject(req, id);
  if (denied) return denied;
  return NextResponse.json({ stopped: stopMp4(id) });
}
