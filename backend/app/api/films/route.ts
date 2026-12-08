import { NextResponse } from "next/server";
import { z } from "zod";
import { blockedReason } from "@agents/moderation";
import { apiError } from "@/lib/api";
import { createFilm, listFilms } from "@/lib/film/data";
import { ALL_ASPECTS, aspectsOf, FILM_KINDS, FILM_STYLE_IDS } from "@/lib/film/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** AI films and images (shared by the team), the most recently changed first */
export async function GET() {
  return NextResponse.json(await listFilms());
}

const CreateBody = z.object({
  /** film: a video · image: pictures only */
  kind: z.enum(FILM_KINDS).default("film"),
  title: z.string().trim().min(1).max(120),
  brief: z.string().max(8000).default(""),
  style: z.enum(FILM_STYLE_IDS).default("cartoon3d"),
  /** default: 16:9 for a film, square for pictures */
  aspect: z.enum(ALL_ASPECTS).optional(),
  targetSeconds: z.number().int().min(10).max(120).default(30),
});

export async function POST(req: Request) {
  const parsed = CreateBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  const { targetSeconds, aspect = aspectsOf(parsed.data.kind)[0], ...v } = parsed.data;
  if (!aspectsOf(v.kind).includes(aspect)) return apiError(400, "invalid_aspect", `A ${v.kind} can be ${aspectsOf(v.kind).join(", ")}.`);
  const blocked = await blockedReason(`${v.title}\n${v.brief}`, "request");
  if (blocked) return apiError(422, "content_blocked", blocked);
  return NextResponse.json(await createFilm({ ...v, aspect, settings: { targetSeconds } }), { status: 201 });
}
