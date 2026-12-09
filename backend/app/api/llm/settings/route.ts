import { NextResponse } from "next/server";
import { requireUserOrAdmin } from "@/lib/access";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { EFFORTS, getLlmSettings, LLM_PROVIDERS, publicLlmSettings, resolveCloud, saveLlmSettings, validateCloud, type LlmProvider } from "@agents/llm-providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Which model the agents use (local / Claude / ChatGPT / Groq). API keys are write-only: only `hasXKey` flags are returned. */
export async function GET(req: Request) {
  const denied = await requireUserOrAdmin(req);
  if (denied) return denied;
  return NextResponse.json(publicLlmSettings(await getLlmSettings()));
}

const PatchBody = z.object({
  provider: z.enum(LLM_PROVIDERS as [LlmProvider, ...LlmProvider[]]).optional(),
  /** how hard the cloud model thinks (the chat box's Effort) */
  effort: z.enum(EFFORTS).optional(),
  /** "" removes the stored key */
  anthropicApiKey: z.string().max(400).optional(),
  anthropicModel: z.string().max(120).optional(),
  openaiApiKey: z.string().max(400).optional(),
  openaiModel: z.string().max(120).optional(),
  groqApiKey: z.string().max(400).optional(),
  groqModel: z.string().max(120).optional(),
});

const envKey = (p: LlmProvider) =>
  p === "anthropic" ? process.env.ANTHROPIC_API_KEY : p === "openai" ? process.env.OPENAI_API_KEY : p === "groq" ? process.env.GROQ_API_KEY : undefined;

export async function PATCH(req: Request) {
  const denied = await requireUserOrAdmin(req);
  if (denied) return denied;
  const parsed = PatchBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  const cur = await getLlmSettings();
  const d = parsed.data;
  const provider = d.provider ?? cur.provider;
  const hasKey = (patch: string | undefined, stored: string | null) => (patch === undefined ? !!stored : !!patch.trim() || !!envKey(provider));
  if (provider === "anthropic" && !hasKey(d.anthropicApiKey, cur.anthropicApiKey)) return apiError(400, "missing_key", "Add an Anthropic API key to use Claude.");
  if (provider === "openai" && !hasKey(d.openaiApiKey, cur.openaiApiKey)) return apiError(400, "missing_key", "Add an OpenAI API key to use ChatGPT.");
  if (provider === "groq" && !hasKey(d.groqApiKey, cur.groqApiKey)) return apiError(400, "missing_key", "Add a Groq API key to use Groq.");

  // validate the key + model with a real request before saving: a bad key, a model the key can't use or an
  // account without credits is refused with the reason, and nothing is stored
  // changing only the effort keeps the key and model as they are: nothing to verify
  if (provider !== "local" && Object.keys(d).some((k) => k !== "effort")) {
    const patch = {
      anthropic: { apiKey: d.anthropicApiKey, model: d.anthropicModel },
      openai: { apiKey: d.openaiApiKey, model: d.openaiModel },
      groq: { apiKey: d.groqApiKey, model: d.groqModel },
    }[provider];
    const cloud = await resolveCloud(provider, patch, cur);
    const check = await validateCloud(cloud);
    if (!check.ok) return apiError(check.reachable ? 400 : 503, check.reachable ? "invalid_key" : "unreachable", check.error ?? "This API key could not be verified.");
  }
  return NextResponse.json(publicLlmSettings(await saveLlmSettings(d)));
}
