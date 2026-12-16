import { NextResponse } from "next/server";
import { z } from "zod";
import { enhancePrompt } from "@agents/enhance";
import { LlmUnavailableError } from "@agents/llm";
import { blockedReason } from "@agents/moderation";
import { requireUser } from "@/lib/access";
import { apiError } from "@/lib/api";
import { brandBrief, getBrand } from "@/lib/brand";
import { ALL_ASPECTS, FILM_STYLE_IDS } from "@/lib/film/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Body = z.object({
  text: z.string().trim().min(3).max(2000),
  kind: z.enum(["film", "image"]),
  seconds: z.number().int().min(5).max(120).optional(),
  aspect: z.enum(ALL_ASPECTS).optional(),
  style: z.enum(FILM_STYLE_IDS).optional(),
});

/**
 * "Improve": a short idea for an AI video or picture → a fuller request (the app's text model, 1 or 2 cents;
 * no kie.ai credits). The person edits it and sends it as usual.
 */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", "Type your idea first (at least a few words).");
  const { text, kind, seconds, aspect, style } = parsed.data;
  const blocked = await blockedReason(text, "request");
  if (blocked) return apiError(422, "content_blocked", blocked);
  try {
    const brand = await getBrand();
    const better = await enhancePrompt({ text, kind, choices: { seconds, aspect, style }, brand: brandBrief(brand), screens: brand.screens.map((s) => s.note) }, req.signal);
    return NextResponse.json({ text: better });
  } catch (e) {
    if (e instanceof LlmUnavailableError) return apiError(503, "llm_unavailable", e.message);
    if (req.signal.aborted) return apiError(499, "cancelled", "Stopped.");
    console.error("[film] improve failed", e);
    return apiError(502, "improve_failed", "Couldn't improve it this time. Try again, or send it as it is.");
  }
}
