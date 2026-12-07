import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { claimProjects, userFromRequest } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ ids: z.array(z.string().min(1).max(64)).max(500) });

/** Give the signed-in user the listed projects that have no owner yet (made before accounts were on the server). */
export async function POST(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in again.");
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_request", "Invalid project list.");
  return NextResponse.json({ claimed: await claimProjects(user.id, parsed.data.ids) });
}
