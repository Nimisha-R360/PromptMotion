import { NextResponse } from "next/server";
import { z } from "zod";
import { blockedReason } from "@agents/moderation";
import { requireUser } from "@/lib/access";
import { apiError } from "@/lib/api";
import { getBrand, updateBrand } from "@/lib/brand";
import { BRAND_COLOR, BRAND_LIMITS } from "@/lib/brand-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** the team's brand kit (one for the whole team) */
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  return NextResponse.json(await getBrand());
}

const Body = z.object({
  name: z.string().max(BRAND_LIMITS.name).optional(),
  about: z.string().max(BRAND_LIMITS.about).optional(),
  audience: z.string().max(BRAND_LIMITS.audience).optional(),
  colors: z.array(z.string().regex(BRAND_COLOR, "A colour is written like #1A73E8.")).max(BRAND_LIMITS.colors).optional(),
});

export async function PATCH(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  const p = parsed.data;
  // the kit's words go into every video's plan: checked like every other request
  const blocked = await blockedReason([p.name, p.about, p.audience].filter(Boolean).join("\n"), "request");
  if (blocked) return apiError(422, "content_blocked", blocked);
  return NextResponse.json(await updateBrand(p));
}
