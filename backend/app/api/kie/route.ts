import { NextResponse } from "next/server";
import { requireUserOrAdmin } from "@/lib/access";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { teamSpend } from "@/lib/film/data";
import { KieError, kieCredits, kieKey, saveKieKey } from "@/lib/kie/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * kie.ai (the image/video/voice models of AI films): whether a key is set (never the key), the balance right now
 * (a free request) and what the app has spent, for the team's budget.
 */
async function status() {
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
  return { hasKey: !!key, source, credits, error, spent: await teamSpend() };
}

export async function GET(req: Request) {
  const denied = await requireUserOrAdmin(req);
  if (denied) return denied;
  return NextResponse.json(await status());
}

const PatchBody = z.object({
  /** the key; "" removes it */
  apiKey: z.string().max(200),
});

export async function PATCH(req: Request) {
  const denied = await requireUserOrAdmin(req);
  if (denied) return denied;
  const parsed = PatchBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  const apiKey = parsed.data.apiKey.trim();
  // a new key is checked with one free request (the balance) before it's saved
  if (apiKey) {
    try {
      await kieCredits(apiKey);
    } catch (e) {
      const ke = e instanceof KieError ? e : null;
      return apiError(ke?.code === 0 ? 503 : 400, ke?.code === 0 ? "unreachable" : "invalid_key", ke?.message ?? "This key could not be checked.");
    }
  }
  await saveKieKey(apiKey);
  return NextResponse.json(await status());
}
