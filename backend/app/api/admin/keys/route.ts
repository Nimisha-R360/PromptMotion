import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { requireAdmin } from "@/lib/admin/auth";
import { isLlmProvider, listKeys, saveMediaKey } from "@/lib/admin/keys";
import { getLlmSettings, resolveCloud, saveLlmSettings, validateCloud } from "@agents/llm-providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Which providers have a key (the keys themselves never leave the server). */
export async function GET(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  return NextResponse.json({ data: await listKeys() });
}

const Body = z.object({
  provider: z.string().trim().min(1).max(40),
  /** "" removes the stored key */
  apiKey: z.string().max(400),
});

const SETTING = { anthropic: "anthropicApiKey", openai: "openaiApiKey", groq: "groqApiKey" } as const;

/** Save, replace or remove a provider's API key. Language-model keys are checked with a real request first. */
export async function PATCH(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  const { provider } = parsed.data;
  const apiKey = parsed.data.apiKey.trim();

  if (isLlmProvider(provider)) {
    const cur = await getLlmSettings();
    if (!apiKey) {
      if (cur.provider === provider) return apiError(409, "in_use", "The agents use this provider: switch them to another model before removing its key.");
    } else {
      const check = await validateCloud(await resolveCloud(provider, { apiKey }, cur));
      if (!check.ok) return apiError(check.reachable ? 400 : 503, check.reachable ? "invalid_key" : "unreachable", check.error ?? "This API key could not be verified.");
    }
    await saveLlmSettings({ [SETTING[provider]]: apiKey });
    return NextResponse.json({ data: await listKeys() });
  }

  if (!(await listKeys()).some((k) => k.provider === provider)) return apiError(404, "not_found", "No model in the catalog uses this provider.");
  await saveMediaKey(provider, apiKey);
  return NextResponse.json({ data: await listKeys() });
}
