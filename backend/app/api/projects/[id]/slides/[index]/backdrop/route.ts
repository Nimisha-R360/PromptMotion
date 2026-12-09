import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, sse } from "@/lib/api";
import { denyProject } from "@/lib/access";
import { startJob } from "@/lib/jobs";
import { getProject } from "@/lib/data/projects";
import { MediaRejectedError, mediaMime, saveAsset } from "@/lib/assets";
import { ActionError, removeBackdrop, setBackdrop, setClipBackdrop } from "@agents/actions";
import { setActivity, type LlmPhase } from "@agents/llm";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({
  /** what the video should show; default: the slide's outline words, else its title */
  query: z.string().max(80).optional(),
  /** the next video for the same words */
  shuffle: z.boolean().optional(),
});

type Params = { params: Promise<{ id: string; index: string }> };

/** Put a free stock video (Pixabay / Pexels) behind a slide, or Shuffle to the next one. Streamed as SSE (search + download). */
export async function POST(req: Request, { params }: Params) {
  const { id, index: idxStr } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts)
  const denied = await denyProject(req, id);
  if (denied) return denied;
  const index = Number(idxStr);
  const project = await getProject(id);
  if (!project) return apiError(404, "not_found", "Project not found");
  if (!project.slides[index]?.spec) return apiError(404, "not_found", "That slide has no design yet");
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  // one running job per project (durable, across server instances); the work survives a dropped stream
  const job = await startJob(id, "slide", `Finding a background video for slide ${index + 1}…`);
  if (!job) return apiError(409, "busy", "A generation is already running for this project");

  return sse(async (send) => {
    const r = {
      status: (phase: LlmPhase, text: string) => {
        setActivity({ projectId: id, phase, label: text });
        job.setLabel(text);
        send("status", { text, phase });
      },
    };
    try {
      await job.run(async () => {
        await setBackdrop(id, index, parsed.data, r);
        send("done", await getProject(id));
      });
    } catch (e) {
      if (!(e instanceof ActionError)) throw e;
      send("error", { message: e.message });
    } finally {
      setActivity(null);
    }
  });
}

/** same limit as clips attached in the chat */
const MAX_UPLOAD = 40 * 1024 * 1024;

/**
 * Upload your own video as a slide's background (multipart: `file`, and `duration` in seconds as measured by the
 * browser). The file is stored as a background video: removing or replacing it deletes it again.
 */
export async function PUT(req: Request, { params }: Params) {
  const { id, index: idxStr } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts)
  const denied = await denyProject(req, id);
  if (denied) return denied;
  const index = Number(idxStr);
  const project = await getProject(id);
  if (!project) return apiError(404, "not_found", "Project not found");
  if (!project.slides[index]?.spec) return apiError(404, "not_found", "That slide has no design yet");
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || !file.size) return apiError(400, "no_file", "Choose a video file to upload");
  const mime = mediaMime(file.name);
  if (!mime?.startsWith("video/")) return apiError(400, "unsupported", `${file.name} isn't a video clip: upload an .mp4, .webm or .mov file.`);
  if (file.size > MAX_UPLOAD) return apiError(413, "too_large", "That video is larger than 40 MB: pick a shorter clip, or a smaller size (720p is plenty).");
  const job = await startJob(id, "slide", `Adding your video to slide ${index + 1}…`);
  if (!job) return apiError(409, "busy", "A generation is already running for this project");
  try {
    await job.run(async () => {
      // the file's real contents are checked before it's stored (saveAsset → safeMedia)
      const ref = await saveAsset(id, Buffer.from(await file.arrayBuffer()), mime, file.name, "backdrop");
      await setClipBackdrop(id, index, ref, { duration: Number(form!.get("duration")) || undefined });
    });
  } catch (e) {
    if (e instanceof MediaRejectedError) return apiError(400, "unsupported", `${file.name} can't be used (${e.message}).`);
    if (e instanceof ActionError) return apiError(409, "invalid", e.message);
    throw e;
  }
  return NextResponse.json(await getProject(id));
}

/** Take the background video off a slide. */
export async function DELETE(req: Request, { params }: Params) {
  const { id, index: idxStr } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts)
  const denied = await denyProject(req, id);
  if (denied) return denied;
  const index = Number(idxStr);
  if (!(await getProject(id))) return apiError(404, "not_found", "Project not found");
  const job = await startJob(id, "slide", `Removing the background video from slide ${index + 1}…`);
  if (!job) return apiError(409, "busy", "A generation is already running for this project");
  try {
    await job.run(() => removeBackdrop(id, index));
  } catch (e) {
    if (e instanceof ActionError) return apiError(409, "no_backdrop", e.message);
    throw e;
  }
  return NextResponse.json(await getProject(id));
}
