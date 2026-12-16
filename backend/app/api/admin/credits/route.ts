import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { requireAdmin } from "@/lib/admin/auth";
import { creditStatus, saveCreditLimits } from "@/lib/admin/credits";
import { kieCredits } from "@agents/generators/kie";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The kie.ai credit limits and what the team has used of them. */
export async function GET(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  return NextResponse.json(await creditStatus((await kieCredits()).credits));
}

const limit = z.number().positive().max(10_000_000).nullable();
const Body = z.object({ teamDay: limit, teamMonth: limit, personDay: limit, personMonth: limit, perVideo: limit, lowBalance: limit });

/** Save the kie.ai credit limits (null: no limit). */
export async function PUT(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", "Each limit is a number of credits above 0, or empty for no limit.");
  await saveCreditLimits(parsed.data);
  return NextResponse.json(await creditStatus((await kieCredits()).credits));
}
