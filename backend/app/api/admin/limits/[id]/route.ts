import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { requireAdmin } from "@/lib/admin/auth";
import { deleteLimit, updateLimit } from "@/lib/admin/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const Body = z.object({ maxTokens: z.number().int().min(1).max(1e13).optional(), enabled: z.boolean().optional() });

export async function PATCH(req: Request, { params }: Ctx) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const { id } = await params;
  if (!/^\d+$/.test(id)) return apiError(404, "not_found", "Limit not found");
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  const l = await updateLimit(id, parsed.data);
  if (!l) return apiError(404, "not_found", "Limit not found");
  return NextResponse.json(l);
}

export async function DELETE(req: Request, { params }: Ctx) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const { id } = await params;
  if (!/^\d+$/.test(id) || !(await deleteLimit(id))) return apiError(404, "not_found", "Limit not found");
  return new Response(null, { status: 204 });
}
