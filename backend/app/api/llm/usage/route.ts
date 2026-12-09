import { NextResponse } from "next/server";
import { requireUserOrAdmin } from "@/lib/access";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { activeCloud } from "@agents/llm-providers";
import { setCredit, usageSummary } from "@agents/usage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const selected = async () => {
  const cloud = await activeCloud();
  return cloud ? { provider: cloud.provider, model: cloud.model } : { provider: "local", model: "local" };
};

/** Tokens used and money spent on the selected model, and what's left of the starting credit (if one is set). */
export async function GET(req: Request) {
  const denied = await requireUserOrAdmin(req);
  if (denied) return denied;
  const { provider, model } = await selected();
  return NextResponse.json(await usageSummary(provider, model));
}

const PatchBody = z.object({
  /** the provider account's balance right now, in USD (null removes it). Spending is counted from this moment. */
  creditUsd: z.number().finite().min(0).max(100_000).nullable(),
});

export async function PATCH(req: Request) {
  const denied = await requireUserOrAdmin(req);
  if (denied) return denied;
  const parsed = PatchBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  const { provider, model } = await selected();
  if (provider === "local") return apiError(400, "local_model", "The local model is free: there is no credit to track.");
  await setCredit(provider, parsed.data.creditUsd);
  return NextResponse.json(await usageSummary(provider, model));
}
