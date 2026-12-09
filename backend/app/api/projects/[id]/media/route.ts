import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { denyProject } from "@/lib/access";
import { getProject } from "@/lib/data/projects";
import { MediaRejectedError, mediaMime, safeMedia, saveAsset } from "@/lib/assets";

export const runtime = "nodejs";

const MAX_BYTES = 40 * 1024 * 1024;

/** Attach images / video clips to a project; the Director agent places them on slides (see lib/actions.ts placeMedia). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts)
  const denied = await denyProject(req, id);
  if (denied) return denied;
  if (!(await getProject(id))) return apiError(404, "not_found", "Project not found");
  const form = await req.formData().catch(() => null);
  if (!form) return apiError(400, "invalid_body", "Expected multipart/form-data");
  const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) return apiError(400, "no_files", "Attach an image or video clip");
  if (files.reduce((n, f) => n + f.size, 0) > MAX_BYTES) return apiError(413, "too_large", "Attachments are larger than 40 MB");
  const bad = files.find((f) => !mediaMime(f.name));
  if (bad) return apiError(400, "unsupported", `Unsupported file: ${bad.name}. Attach images (.png .jpg .webp .gif .svg) or video clips (.mp4 .webm .mov)`);
  // check every file's real contents before saving any of them (SVGs come back as PNG)
  const checked: { data: Buffer; mime: string; name: string }[] = [];
  for (const f of files) {
    try {
      checked.push({ ...(await safeMedia(Buffer.from(await f.arrayBuffer()), mediaMime(f.name)!)), name: f.name });
    } catch (e) {
      if (e instanceof MediaRejectedError) return apiError(400, "unsupported", `Unsupported file: ${f.name} (${e.message}).`);
      throw e;
    }
  }
  const refs: string[] = [];
  // sequential: keeps the files in the order they were attached
  for (const f of checked) refs.push(await saveAsset(id, f.data, f.mime, f.name));
  return NextResponse.json({ refs, project: await getProject(id) }, { status: 201 });
}
