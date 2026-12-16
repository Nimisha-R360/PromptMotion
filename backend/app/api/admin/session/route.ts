import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { currentAdmin } from "@/lib/admin/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Who is signed in to the admin console (401 when nobody), and whether they must choose their own password first. */
export async function GET(req: Request) {
  const admin = await currentAdmin(req);
  if (!admin) return apiError(401, "admin_unauthorized", "Sign in to the admin console.");
  return NextResponse.json({ ok: true, email: admin.email, mustChangePassword: admin.mustChangePassword, canChangePassword: !admin.viaServerToken });
}
