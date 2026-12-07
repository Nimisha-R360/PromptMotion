import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { requireAdmin } from "@/lib/admin/auth";
import { findLlm } from "@/lib/admin/catalog";
import { EFFORTS, getLlmSettings, LLM_PROVIDERS, publicLlmSettings, resolveCloud, saveLlmSettings, validateCloud, type LlmProvider } from "@agents/llm-providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  provider: z.enum(LLM_PROVIDERS as [LlmProvider, ...LlmProvider[]]),
  /** a language model enabled in the catalog (cloud providers) */
  model: z.string().trim().min(1).max(120).optional(),
  effort: z.enum(EFFORTS).optional(),
});

const MODEL_SETTING = { anthropic: "anthropicModel", openai: "openaiModel", groq: "groqModel" } as const;

/** Choose the model the agents run on (and how hard it thinks). A cloud model is checked with a real request first. */
export async function PATCH(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  const { provider, model, effort } = parsed.data;
  if (provider === "local") return NextResponse.json(publicLlmSettings(await saveLlmSettings({ provider, ...(effort ? { effort } : {}) })));

  const cur = await getLlmSettings();
  const cloud = await resolveCloud(provider, { model }, cur);
  const entry = await findLlm(provider, cloud.model);
  if (!entry || !entry.enabled) return apiError(400, "invalid_model", `${cloud.model} isn't an enabled ${provider} model in the catalog.`);
  if (!cloud.apiKey) return apiError(400, "missing_key", `Add a ${provider} API key first.`);
  const check = await validateCloud(cloud);
  if (!check.ok) return apiError(check.reachable ? 400 : 503, check.reachable ? "invalid_key" : "unreachable", check.error ?? "This model could not be verified.");
  return NextResponse.json(publicLlmSettings(await saveLlmSettings({ provider, [MODEL_SETTING[provider]]: cloud.model, ...(effort ? { effort } : {}) })));
}
