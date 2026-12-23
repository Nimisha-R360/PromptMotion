import { NextResponse } from "next/server";
import { denyFilm } from "@/lib/access";
import { z } from "zod";
import { LlmUnavailableError } from "@agents/llm";
import { blockedReason } from "@agents/moderation";
import { apiError } from "@/lib/api";
import { chatTurn } from "@/lib/film/chat";
import { CHANGE_MAX } from "@/lib/film/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const Body = z.object({
  message: z.string().trim().min(2).max(6000),
  // "Fix it" on a shot's video: only the video is made again when its first picture is right
  fix: z.object({ kind: z.literal("clip"), target: z.string().min(1).max(64) }).optional(),
  // the Change box on a picture: the director changes the shot, and the picture is edited (not drawn again)
  picture: z.object({ target: z.string().min(1).max(64), change: z.string().trim().min(2).max(CHANGE_MAX) }).optional(),
  // the Change box on a video: the director changes the shot, and the video is made again from it
  video: z.object({ target: z.string().min(1).max(64), change: z.string().trim().min(2).max(CHANGE_MAX) }).optional(),
});

/** talk to the AI director: it writes or changes the plan (the app's text model, not kie.ai credits) */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // API layer: a film is only for its owner (lib/access.ts)
  const access = await denyFilm(req, id);
  if (access instanceof Response) return access;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", "Write a message first.");
  const blocked = await blockedReason(parsed.data.message, "request");
  if (blocked) return apiError(422, "content_blocked", blocked);
  try {
    const film = await chatTurn(id, parsed.data.message, req.signal, parsed.data.fix, parsed.data.picture, parsed.data.video);
    if (!film) return apiError(404, "not_found", "Film not found");
    return NextResponse.json(film);
  } catch (e) {
    if (e instanceof LlmUnavailableError) return apiError(503, "llm_unavailable", e.message);
    if (req.signal.aborted) return apiError(499, "cancelled", "Stopped.");
    console.error("[film] director failed", e);
    return apiError(502, "director_failed", (e as Error).message?.slice(0, 300) || "The director couldn't answer. Try again.");
  }
}
