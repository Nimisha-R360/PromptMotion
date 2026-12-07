import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { requireAdmin } from "@/lib/admin/auth";
import { createLimit, LimitError, listLimits } from "@/lib/admin/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  return NextResponse.json({ data: await listLimits() });
}

const Body = z
  .object({
    scope: z.enum(["global", "provider", "model"]),
    target: z.string().trim().min(1).max(120).nullable().optional(),
    period: z.enum(["day", "month"]),
    maxTokens: z.number().int().min(1).max(1e13),
    enabled: z.boolean().optional(),
  })
  .refine((b) => b.scope === "global" || !!b.target, { message: "Choose the provider or model the limit is for.", path: ["target"] });

/** Add a token limit. */
export async function POST(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  try {
    return NextResponse.json(await createLimit({ ...parsed.data, target: parsed.data.target ?? null }), { status: 201 });
  } catch (e) {
    if (e instanceof LimitError) return apiError(409, "exists", e.message);
    throw e;
  }
}
