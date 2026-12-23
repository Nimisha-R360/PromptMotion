import "server-only";
import { exec, query } from "@backend/lib/db";
import { agentDef, type AgentId } from "@backend/lib/agent-registry";
import type { UsagePurpose } from "@backend/lib/usage-types";
import { activeCloud, AUX_MODELS, getLlmSettings, VISION_PROVIDERS, type CloudProvider, type Effort, type LlmProvider, type LlmSettings } from "@agents/llm-providers";

/**
 * Per-agent models (admin console · Agents). An agent without a choice runs on its default (agent-registry.ts:
 * the selected model, its cheaper aux model, or the media model the project picked). Choices are rows in app_settings
 * (`agent.model.<id>` = JSON {provider, model}), read with a short cache like the other model settings.
 */

export interface AgentModelChoice {
  /** local · anthropic · openai · groq for language / vision agents; the media provider (kie) for image / video agents */
  provider: string;
  model: string;
}

const PREFIX = "agent.model.";
const TTL_MS = 5_000;
const g = globalThis as { __pmAgentModels?: { at: number; value: Partial<Record<AgentId, AgentModelChoice>> } | null };

export async function agentModelChoices(): Promise<Partial<Record<AgentId, AgentModelChoice>>> {
  const c = g.__pmAgentModels;
  if (c && Date.now() - c.at < TTL_MS) return c.value;
  const rows = await query<{ key: string; value: string }>(`SELECT key, value FROM app_settings WHERE key LIKE 'agent.model.%'`).catch(() => []);
  const value: Partial<Record<AgentId, AgentModelChoice>> = {};
  for (const r of rows) {
    const id = r.key.slice(PREFIX.length);
    if (!agentDef(id)) continue;
    try {
      const v = JSON.parse(r.value) as AgentModelChoice;
      if (typeof v?.provider === "string" && typeof v?.model === "string") value[id as AgentId] = { provider: v.provider, model: v.model };
    } catch {
      /* a broken row counts as no choice */
    }
  }
  g.__pmAgentModels = { at: Date.now(), value };
  return value;
}

/** Save (or with null, clear) an agent's model. The caller validates the choice. */
export async function setAgentModel(id: AgentId, choice: AgentModelChoice | null): Promise<void> {
  if (choice)
    await exec(`INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`, [
      PREFIX + id,
      JSON.stringify({ provider: choice.provider, model: choice.model }),
    ]);
  else await exec(`DELETE FROM app_settings WHERE key = $1`, [PREFIX + id]);
  g.__pmAgentModels = null;
}

/** Calls made through chatJson without an explicit agent are attributed by what they are for. */
const PURPOSE_AGENT: Partial<Record<UsagePurpose, AgentId>> = { director: "director", outline: "planner", design: "animation", narration: "narrator", memory: "memory", film: "film-director" };
export const agentForPurpose = (purpose: UsagePurpose | undefined): AgentId | null => (purpose ? (PURPOSE_AGENT[purpose] ?? null) : null);

export type CloudTarget = { provider: CloudProvider; apiKey: string | null; model: string; effort: Effort | null };

const keyOf = (s: LlmSettings, p: CloudProvider) => (p === "anthropic" ? s.anthropicApiKey : p === "openai" ? s.openaiApiKey : s.groqApiKey);

/** Warn once per agent and reason (the console shows the fallback in its status too). */
const warned = new Set<string>();
function warnOnce(key: string, msg: string) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[agents] ${msg}`);
}

/**
 * The language model an agent's call runs on: its admin choice, else the default (the selected model, or its aux
 * model for background work). null = the local model.
 */
export async function llmTarget(agent: AgentId | null, aux = false): Promise<CloudTarget | null> {
  const settings = await getLlmSettings();
  const choice = agent ? (await agentModelChoices())[agent] : undefined;
  if (choice) {
    if (choice.provider === "local") return null;
    const p = choice.provider as CloudProvider;
    const apiKey = keyOf(settings, p);
    if (apiKey) return { provider: p, apiKey, model: choice.model, effort: settings.effort };
    warnOnce(`${agent}:key`, `${agent}: ${choice.provider} has no API key any more; using the default model.`);
  }
  const active = await activeCloud(settings);
  return active && aux ? { ...active, model: AUX_MODELS[active.provider] } : active;
}

/** The vision model an agent looks with: its admin choice (Claude or ChatGPT), else the active provider's aux model. */
export async function visionTarget(agent: AgentId | null): Promise<{ provider: CloudProvider; apiKey: string; model: string } | null> {
  const settings = await getLlmSettings();
  const choice = agent ? (await agentModelChoices())[agent] : undefined;
  if (choice && VISION_PROVIDERS.includes(choice.provider as CloudProvider)) {
    const p = choice.provider as CloudProvider;
    const apiKey = keyOf(settings, p);
    if (apiKey) return { provider: p, apiKey, model: choice.model };
    warnOnce(`${agent}:key`, `${agent}: ${choice.provider} has no API key any more; using the default vision model.`);
  }
  const cloud = await activeCloud(settings).catch(() => null);
  if (!cloud?.apiKey || !VISION_PROVIDERS.includes(cloud.provider)) return null;
  return { provider: cloud.provider, apiKey: cloud.apiKey, model: AUX_MODELS[cloud.provider] };
}

/** The admin's default image / video model for a media agent, or null. */
export async function agentMediaModel(agent: AgentId): Promise<string | null> {
  return (await agentModelChoices())[agent]?.model ?? null;
}

/** What an agent runs on right now, for the console. */
export async function effectiveModel(agent: AgentId): Promise<{ provider: LlmProvider | string; model: string } | null> {
  const def = agentDef(agent);
  if (!def || def.kind === "step") return null;
  if (def.kind === "image" || def.kind === "video") {
    const m = await agentMediaModel(agent);
    return m ? { provider: (await agentModelChoices())[agent]!.provider, model: m } : null;
  }
  if (def.kind === "vision") {
    const t = await visionTarget(agent);
    return t ? { provider: t.provider, model: t.model } : null;
  }
  const t = await llmTarget(agent, def.defaultModel === "aux");
  return t ? { provider: t.provider, model: t.model } : { provider: "local", model: process.env.LLM_MODEL?.split(/[\\/]/).pop() || "qwen2.5-3b-instruct" };
}
