import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin/auth";
import { adminOverview } from "@/lib/admin/overview";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Usage totals, the daily series, usage by model and purpose, recent calls and the limits. ?days=7|30|90 */
export async function GET(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const d = Number(new URL(req.url).searchParams.get("days"));
  const days = [7, 30, 90].includes(d) ? d : 30;
  return NextResponse.json(await adminOverview(days));
}
