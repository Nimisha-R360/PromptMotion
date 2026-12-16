import { NextResponse } from "next/server";
import { denyFilm } from "@/lib/access";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { creditLimitReason } from "@/lib/admin/credits";
import { getFilm } from "@/lib/film/data";
import { FilmError, planStep, startStep } from "@/lib/film/generate";
import { KieError, kieCredits } from "@/lib/kie/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const Body = z.object({
  kind: z.enum(["look", "frame", "clip", "voice"]),
  /** character ids (look) or shot ids */
  targets: z.array(z.string().max(40)).min(1).max(40),
  /** only estimate the cost (and read the balance); start nothing */
  dryRun: z.boolean().optional(),
});

/** start making pictures / clips / voices (after checking the credit limits and the kie.ai balance cover the estimate) */
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  // API layer: a film is only for its owner (lib/access.ts)
  const access = await denyFilm(req, id);
  if (access instanceof Response) return access;
  const { user } = access;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  const { kind, targets, dryRun } = parsed.data;
  try {
    if (dryRun) {
      const film = await getFilm(id);
      if (!film) return apiError(404, "not_found", "Film not found");
      const jobs = await planStep(film, kind, targets);
      const paid = !(kind === "voice" && film.settings.voiceEngine === "local");
      const balance = paid ? await kieCredits().catch(() => null) : null;
      const estimate = jobs.filter((j) => !j.blocked).reduce((t, j) => t + j.credits, 0);
      // a credit limit that would stop it (said before the person is asked to approve the cost)
      const limit = paid && estimate > 0 ? await creditLimitReason({ userId: user.id, filmId: id, estimate }) : null;
      return NextResponse.json({ estimate, balance, jobs, limit });
    }
    const r = await startStep(id, kind, targets, user.id);
    return NextResponse.json({ ...r, film: await getFilm(id) });
  } catch (e) {
    if (e instanceof FilmError) return apiError(e.status, e.code, e.message);
    if (e instanceof KieError) return apiError(e.code === 402 ? 402 : e.code === 0 ? 503 : 502, "kie", e.message);
    throw e;
  }
}
