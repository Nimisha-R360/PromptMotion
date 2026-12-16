import { NextResponse } from "next/server";
import { requireUserOrAdmin } from "@/lib/access";
import { getCreditLimits } from "@/lib/admin/credits";
import { teamSpend } from "@/lib/film/data";
import { KieError, kieCredits, kieKey } from "@/lib/kie/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * kie.ai (the image/video/voice models): whether a key is set (never the key), the balance right now (a free request),
 * what the app has spent, and whether the balance is below the admin's warning level. The key itself is set only in
 * the admin console (API keys).
 */
export async function GET(req: Request) {
  const denied = await requireUserOrAdmin(req);
  if (denied) return denied;
  const { key, source } = await kieKey();
  let credits: number | null = null;
  let error: string | null = null;
  if (key) {
    try {
      credits = await kieCredits(key);
    } catch (e) {
      error = e instanceof KieError ? e.message : "Couldn't check the kie.ai balance.";
    }
  }
  const { lowBalance } = await getCreditLimits();
  return NextResponse.json({ hasKey: !!key, source, credits, error, spent: await teamSpend(), lowBalance, low: credits !== null && lowBalance !== null && credits < lowBalance });
}
