import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin/auth";
import { adminUsers } from "@/lib/admin/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Every user with their token usage (today, this month, the last `days` days) and Kie.ai generations. */
export async function GET(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const days = [7, 30, 90].includes(Number(new URL(req.url).searchParams.get("days"))) ? Number(new URL(req.url).searchParams.get("days")) : 30;
  return NextResponse.json(await adminUsers(days));
}
