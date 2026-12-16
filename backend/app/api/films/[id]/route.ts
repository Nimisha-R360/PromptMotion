import { NextResponse } from "next/server";
import { denyFilm } from "@/lib/access";
import { z } from "zod";
import { blockedReason } from "@agents/moderation";
import { apiError } from "@/lib/api";
import { deleteFilm, getFilm, updateFilm } from "@/lib/film/data";
import { MAX_ON_SCREEN, normalizePlan } from "@/lib/film/plan";
import { resumeFilm } from "@/lib/film/generate";
import { ALL_ASPECTS, aspectsOf, ELEVENLABS_VOICES, FILM_STAGES, FILM_STYLE_IDS, IMAGE_MODEL_IDS, MAX_CHARACTERS, MAX_LINES, MAX_SHOTS, stagesOf, VIDEO_MODEL_IDS } from "@/lib/film/types";
import { VOICE_IDS } from "@/lib/voice/voices";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** the film with everything made for it; unfinished tasks are picked up again (after a server restart) */
export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  // API layer: a film is only for its owner (lib/access.ts)
  const access = await denyFilm(req, id);
  if (access instanceof Response) return access;
  await resumeFilm(id);
  const film = await getFilm(id);
  if (!film) return apiError(404, "not_found", "Film not found");
  return NextResponse.json(film);
}

const Character = z.object({
  id: z.string().max(40).optional(),
  name: z.string().max(60),
  kind: z.enum(["character", "person", "product", "place"]),
  look: z.string().max(600),
  voice: z.string().max(200).default(""),
});
const Shot = z.object({
  id: z.string().max(40).optional(),
  title: z.string().max(80),
  action: z.string().max(800),
  camera: z.string().max(200),
  narration: z.string().max(600),
  dialogue: z.array(z.object({ speaker: z.string().max(60), line: z.string().max(200) })).max(MAX_LINES).default([]),
  place: z.string().max(60).default(""),
  continuity: z.string().max(500).default(""),
  seconds: z.number().min(1).max(30),
  cast: z.array(z.string().max(60)).max(MAX_CHARACTERS),
  onScreen: z.string().max(MAX_ON_SCREEN).optional(),
  screen: z.string().max(40).optional(),
});
const PatchBody = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  brief: z.string().max(8000).optional(),
  style: z.enum(FILM_STYLE_IDS).optional(),
  aspect: z.enum(ALL_ASPECTS).optional(),
  settings: z
    .object({
      targetSeconds: z.number().int().min(10).max(120),
      imageModel: z.enum(IMAGE_MODEL_IDS),
      videoModel: z.enum(VIDEO_MODEL_IDS),
      voiceEngine: z.enum(["local", "elevenlabs"]),
      voice: z.enum([...VOICE_IDS, ...ELEVENLABS_VOICES] as [string, ...string[]]),
      captions: z.boolean(),
      clipSound: z.boolean(),
      music: z.string().regex(/^(auto|none|[A-Za-z0-9_-]{4,40})$/, "Choose music from the brand kit."),
    })
    .partial()
    .optional(),
  /** the guided flow's step (approving one moves to the next) */
  stage: z.enum(FILM_STAGES).optional(),
  /** the edited shot list (null clears it) */
  plan: z
    .object({
      characters: z.array(Character).max(MAX_CHARACTERS),
      shots: z.array(Shot).max(MAX_SHOTS),
      endCard: z.string().max(MAX_ON_SCREEN).optional(),
      note: z.string().max(60).optional(),
      language: z.string().max(30).optional(),
    })
    .nullable()
    .optional(),
});

export async function PATCH(req: Request, { params }: Ctx) {
  const { id } = await params;
  // API layer: a film is only for its owner (lib/access.ts)
  const access = await denyFilm(req, id);
  if (access instanceof Response) return access;
  const parsed = PatchBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  const p = parsed.data;
  const current = await getFilm(id);
  if (!current) return apiError(404, "not_found", "Film not found");
  // pictures have no videos: their own sizes, and only the plan and pictures steps
  if (p.aspect && !aspectsOf(current.kind).includes(p.aspect)) return apiError(400, "invalid_aspect", `This can be ${aspectsOf(current.kind).join(", ")}.`);
  if (p.stage && !stagesOf(current.kind).includes(p.stage)) return apiError(400, "invalid_stage", "Pictures don't have that step.");
  // what the team types goes into image/video prompts: checked like every other request
  const text = [
    p.title,
    p.brief,
    ...(p.plan?.characters ?? []).flatMap((c) => [c.name, c.look, c.voice]),
    ...(p.plan?.shots ?? []).flatMap((s) => [s.action, s.narration, s.continuity, s.onScreen, ...s.dialogue.map((d) => d.line)]),
    p.plan?.endCard,
    p.plan?.note,
  ]
    .filter(Boolean)
    .join("\n");
  const blocked = await blockedReason(text, "request");
  if (blocked) return apiError(422, "content_blocked", blocked);
  const film = await updateFilm(id, { ...p, plan: p.plan === undefined ? undefined : p.plan && normalizePlan(p.plan, current.kind) });
  if (!film) return apiError(404, "not_found", "Film not found");
  return NextResponse.json(film);
}

export async function DELETE(req: Request, { params }: Ctx) {
  const { id } = await params;
  // API layer: a film is only for its owner (lib/access.ts)
  const access = await denyFilm(req, id);
  if (access instanceof Response) return access;
  if (!(await deleteFilm(id))) return apiError(404, "not_found", "Film not found");
  return new Response(null, { status: 204 });
}
