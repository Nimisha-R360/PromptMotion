import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { requireAdmin } from "@/lib/admin/auth";
import { allModels, findLlm, isMediaModelEnabled } from "@/lib/admin/catalog";
import type { AdminAgent, AdminAgents, AgentModelOption } from "@/lib/admin/types";
import { AGENTS, agentDef, isAgentId, type AgentDef } from "@/lib/agent-registry";
import { agentModelChoices, effectiveModel, setAgentModel } from "@agents/agent-models";
import { getLlmSettings, resolveCloud, validateCloud, VISION_PROVIDERS, type CloudProvider, type LlmSettings } from "@agents/llm-providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin console · Agents: the agents' flow (lib/agent-registry.ts) with the model each one runs on, and choosing an
 * agent's own model. An agent without a choice runs on its default (the agents' model from the API keys tab, its
 * cheaper model, the vision model, or the media model a project picked).
 */

const CLOUD = ["anthropic", "openai", "groq"] as const;
/** the local model's name, as effectiveModel() shows it */
const LLM_MODEL_NAME = process.env.LLM_MODEL?.split(/[\\/]/).pop() || "qwen2.5-3b-instruct";
const hasKey = (s: LlmSettings, p: string) => !!(p === "anthropic" ? s.anthropicApiKey : p === "openai" ? s.openaiApiKey : p === "groq" ? s.groqApiKey : null);

async function options(): Promise<AdminAgents["options"]> {
  const s = await getLlmSettings();
  const models = (await allModels()).filter((m) => m.enabled);
  const opt = (m: { provider: string; modelId: string; name: string }): AgentModelOption => ({ provider: m.provider, modelId: m.modelId, name: m.name });
  const cloud = models.filter((m) => m.kind === "llm" && (CLOUD as readonly string[]).includes(m.provider) && hasKey(s, m.provider)).map(opt);
  return {
    llm: [{ provider: "local", modelId: LLM_MODEL_NAME, name: `Local model (${LLM_MODEL_NAME})` }, ...cloud],
    vision: cloud.filter((m) => VISION_PROVIDERS.includes(m.provider as CloudProvider)),
    image: models.filter((m) => m.kind === "image").map(opt),
    video: models.filter((m) => m.kind === "video").map(opt),
  };
}

async function list(): Promise<AdminAgents> {
  const choices = await agentModelChoices();
  const agents: AdminAgent[] = await Promise.all(
    AGENTS.map(async (a: AgentDef) => ({
      id: a.id,
      name: a.name,
      kind: a.kind,
      layer: a.layer,
      ...(a.service ? { service: a.service } : {}),
      role: a.role,
      defaultModel: a.defaultModel,
      next: [...a.next],
      choice: choices[a.id] ?? null,
      effective: await effectiveModel(a.id).catch(() => null),
    })),
  );
  return { agents, options: await options() };
}

export async function GET(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  return NextResponse.json(await list());
}

const Body = z.union([
  z.object({ id: z.string().min(1).max(60), reset: z.literal(true) }),
  z.object({ id: z.string().min(1).max(60), provider: z.string().trim().min(1).max(40), model: z.string().trim().min(1).max(120) }),
]);

/**
 * Set an agent's model, or `reset` it to its default. A cloud language or vision model is checked with a real
 * request first (a retired model is refused here, not found out later by a failing agent).
 */
export async function PATCH(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  const { id } = parsed.data;
  if (!isAgentId(id)) return apiError(404, "not_found", "No such agent.");
  const def = agentDef(id)!;
  if (def.kind === "step") return apiError(400, "no_model", `${def.name} is a step of the pipeline: it has no model of its own.`);
  if ("reset" in parsed.data) {
    await setAgentModel(id, null);
    return NextResponse.json(await list());
  }
  const { provider, model } = parsed.data;

  if (def.kind === "image" || def.kind === "video") {
    if (!(await isMediaModelEnabled(def.kind, model))) return apiError(400, "invalid_model", `${model} isn't an enabled ${def.kind} model in the catalog.`);
    const entry = (await allModels()).find((m) => m.kind === def.kind && m.modelId === model);
    await setAgentModel(id, { provider: entry?.provider ?? provider, model });
    return NextResponse.json(await list());
  }

  if (provider === "local") {
    if (def.kind === "vision") return apiError(400, "no_vision", "The local model can't look at pictures: choose a Claude or ChatGPT model.");
    await setAgentModel(id, { provider: "local", model: LLM_MODEL_NAME });
    return NextResponse.json(await list());
  }
  if (!(CLOUD as readonly string[]).includes(provider)) return apiError(400, "invalid_provider", `Unknown provider: ${provider}.`);
  if (def.kind === "vision" && !VISION_PROVIDERS.includes(provider as CloudProvider)) return apiError(400, "no_vision", "Only Claude and ChatGPT models can look at pictures.");
  const entry = await findLlm(provider, model);
  if (!entry || !entry.enabled) return apiError(400, "invalid_model", `${model} isn't an enabled ${provider} model in the catalog.`);
  const settings = await getLlmSettings();
  if (!hasKey(settings, provider)) return apiError(400, "missing_key", `Add a ${entry.provider} API key first (API keys tab).`);
  const cloud = await resolveCloud(provider as CloudProvider, { model }, settings);
  const check = await validateCloud(cloud);
  if (!check.ok) return apiError(check.reachable ? 400 : 503, check.reachable ? "invalid_model" : "unreachable", check.error ?? `${model} could not be verified.`);
  await setAgentModel(id, { provider, model });
  return NextResponse.json(await list());
}
