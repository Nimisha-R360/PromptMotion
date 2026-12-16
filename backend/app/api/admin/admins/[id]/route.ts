import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { currentAdmin, LoginError, removeAdmin, requireAdmin } from "@/lib/admin/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Remove an admin (not yourself, and never the last one). */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const admin = (await currentAdmin(req))!;
  const { id } = await params;
  if (!/^\d+$/.test(id)) return apiError(404, "not_found", "That admin doesn't exist.");
  try {
    return NextResponse.json({ data: await removeAdmin(admin, id) });
  } catch (e) {
    if (e instanceof LoginError) return apiError(e.status, e.code, e.message);
    throw e;
  }
}
