import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { requireUser } from "@/lib/access";
import { CharacterError, MAX_INFO, MAX_NAME } from "@/lib/characters";
import { VOICE_IDS } from "@/lib/voice/voices";
import { ActionError } from "@agents/actions-error";
import { pickCharacterTake } from "@agents/services/character";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ takeId: string }> };
/** Google Flow's details step: the name, a voice and the optional character info */
const Body = z.object({ name: z.string().trim().max(MAX_NAME).optional(), voice: z.enum(VOICE_IDS).nullable().optional(), info: z.string().trim().max(MAX_INFO).optional() });

/** The user picks a generated take: it becomes a new character (or the next version of the one it was made for). */
export async function POST(req: Request, { params }: Ctx) {
  const { takeId } = await params;
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return apiError(400, "invalid_body", "Invalid name, voice or character info");
  try {
    return NextResponse.json(
      await pickCharacterTake(user.id, takeId, {
        name: parsed.data.name || undefined,
        voice: parsed.data.voice,
        info: parsed.data.info,
      }),
      { status: 201 },
    );
  } catch (e) {
    if (e instanceof CharacterError) return apiError(e.status, e.code, e.message);
    if (e instanceof ActionError) return apiError(422, "content_blocked", e.message);
    throw e;
  }
}
