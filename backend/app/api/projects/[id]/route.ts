import { NextResponse } from "next/server";
import { blockedReason } from "@agents/moderation";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { denyProject } from "@/lib/access";
import { denyProjectView, withViewCookie } from "@/lib/signed";
import { getProject, moveProjectToBin, setMediaModels, setOutputMode, setVoiceover, updateProject } from "@/lib/data/projects";
import { isMediaModelEnabled } from "@/lib/admin/catalog";
import { cancelJob } from "@/lib/jobs";
import { ELEVEN_VOICE_IDS, VOICE_ENGINES, VOICE_IDS } from "@/lib/voice/voices";
import { warmUp as warmUpVoice } from "@/lib/voice/tts";
import { THEME_IDS } from "@/runtime/themes";
import { MOODS, OUTPUT_MODES } from "@/lib/types";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts); read-only, also with a signed view token
  const { denied, setCookie } = await denyProjectView(req, id);
  if (denied) return denied;
  const project = await getProject(id);
  if (!project) return apiError(404, "not_found", "Project not found");
  return withViewCookie(NextResponse.json(project), setCookie);
}

const PatchBody = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  theme: z.enum(THEME_IDS as [string, ...string[]]).optional(),
  mood: z.enum(MOODS as [string, ...string[]]).optional(),
  /** voiceover settings (merged): on/off, ElevenLabs or the free voice, voice, speed, captions */
  voiceover: z
    .object({
      on: z.boolean(),
      engine: z.enum(VOICE_ENGINES),
      voice: z.enum([...VOICE_IDS, ...ELEVEN_VOICE_IDS]),
      speed: z.number().min(0.8).max(1.2),
      captions: z.boolean(),
    })
    .partial()
    .optional(),
  /** what each slide is made of: animated slides only, or a generated image / video per slide (chat selector) */
  output: z.enum(OUTPUT_MODES).optional(),
  /** the image / video model for generated slides (chat's model picker) */
  mediaModels: z.object({ image: z.string().min(1).max(120), video: z.string().min(1).max(120) }).partial().optional(),
});

export async function PATCH(req: Request, { params }: Ctx) {
  const { id } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts)
  const denied = await denyProject(req, id);
  if (denied) return denied;
  if (!(await getProject(id))) return apiError(404, "not_found", "Project not found");
  const parsed = PatchBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  const { voiceover, output, mediaModels, ...rest } = parsed.data;
  if (output) await setOutputMode(id, output);
  if (mediaModels) {
    // only models enabled in the admin console's catalog
    for (const kind of ["image", "video"] as const) {
      const m = mediaModels[kind];
      if (m && !(await isMediaModelEnabled(kind, m))) return apiError(400, "invalid_model", `“${m}” isn't an available ${kind} model.`);
    }
    await setMediaModels(id, mediaModels);
  }
  // the video's title shows in lists and in the exported page
  const blocked = await blockedReason(rest.title, "request");
  if (blocked) return apiError(422, "content_blocked", blocked);
  await updateProject(id, rest as Parameters<typeof updateProject>[1]);
  if (voiceover) {
    const next = await setVoiceover(id, voiceover);
    // load the free voice's model now, so the first recording doesn't wait for it (ElevenLabs needs nothing loaded)
    if (next.on && next.engine === "local") warmUpVoice();
  }
  return NextResponse.json(await getProject(id));
}

/** Delete: the video moves to the Bin (restorable for 30 days, then removed for good — see /api/bin). */
export async function DELETE(req: Request, { params }: Ctx) {
  const { id } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts)
  const denied = await denyProject(req, id);
  if (denied) return denied;
  if (!(await moveProjectToBin(id))) return apiError(404, "not_found", "Project not found");
  // work the AI was doing on it stops
  await cancelJob(id).catch(() => false);
  return new Response(null, { status: 204 });
}
