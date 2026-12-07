import "server-only";
import { exec, query } from "@/lib/db";
import { allModels } from "./catalog";
import { LLM_PROVIDER_IDS, type ProviderKey } from "./types";

/**
 * API keys in the admin console. Language-model keys are the agents' own settings (agents/llm-providers.ts, validated
 * before saving — see the keys route). The image / video models all go through Kie.ai: its key is kept here (app_settings `media.key.kie`) and used
 * by the Kie generator (agents/generators/kie.ts), falling back to KIE_API_KEY.
 */

const NAMES: Record<string, string> = { anthropic: "Anthropic (Claude)", openai: "OpenAI", groq: "Groq", kie: "Kie.ai (image & video models)" };
export const providerName = (p: string) => NAMES[p] ?? p.charAt(0).toUpperCase() + p.slice(1);

const LLM_SETTING: Record<(typeof LLM_PROVIDER_IDS)[number], string> = { anthropic: "anthropicApiKey", openai: "openaiApiKey", groq: "groqApiKey" };
const envName = (p: string) => `${p.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`;
export const isLlmProvider = (p: string): p is (typeof LLM_PROVIDER_IDS)[number] => (LLM_PROVIDER_IDS as readonly string[]).includes(p);
export const mediaKeySetting = (p: string) => `media.key.${p}`;

/** Every provider that needs a key: the agents' providers, and the vendors of the image / video models in the catalog. */
export async function listKeys(): Promise<ProviderKey[]> {
  const stored = new Set((await query<{ key: string }>(`SELECT key FROM app_settings WHERE key LIKE 'llm.%ApiKey' OR key LIKE 'media.key.%'`)).map((r) => r.key));
  const vendors = [...new Set((await allModels()).filter((m) => m.kind !== "llm").map((m) => m.provider))].filter((p) => !isLlmProvider(p)).sort();
  const llm = LLM_PROVIDER_IDS.map((p): ProviderKey => {
    const has = stored.has(`llm.${LLM_SETTING[p]}`);
    const env = !!process.env[envName(p)]?.trim();
    return { provider: p, name: providerName(p), kind: "llm", hasKey: has || env, fromEnv: !has && env, connected: true };
  });
  const media = vendors.map((p): ProviderKey => {
    const has = stored.has(mediaKeySetting(p));
    const env = !!process.env[envName(p)]?.trim();
    return { provider: p, name: providerName(p), kind: "media", hasKey: has || env, fromEnv: !has && env, connected: p === "kie" };
  });
  return [...llm, ...media];
}

/** Save (or with "" remove) an image / video vendor's key. */
export async function saveMediaKey(provider: string, apiKey: string) {
  if (apiKey.trim())
    await exec(`INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`, [
      mediaKeySetting(provider),
      apiKey.trim(),
    ]);
  else await exec(`DELETE FROM app_settings WHERE key = $1`, [mediaKeySetting(provider)]);
}
