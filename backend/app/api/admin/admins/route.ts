import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { addAdmin, listAdmins, LoginError, requireAdmin } from "@/lib/admin/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Everyone who can sign in to the admin console. */
export async function GET(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  return NextResponse.json({ data: await listAdmins() });
}

const Body = z.object({ email: z.string().trim().min(3).max(200), password: z.string().min(1).max(200) });

/** Add an admin with a temporary password: they choose their own when they first sign in. */
export async function POST(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_request", "Enter an email and a temporary password.");
  try {
    return NextResponse.json({ data: await addAdmin(parsed.data.email, parsed.data.password) }, { status: 201 });
  } catch (e) {
    if (e instanceof LoginError) return apiError(e.status, e.code, e.message);
    throw e;
  }
}
