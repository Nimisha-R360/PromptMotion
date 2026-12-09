/**
 * Versioned prompts (agent-service.png: services own their prompts).
 *
 * Every LLM prompt of the services is defined once, with an id and a version, and the version is recorded on what it
 * produced (shot specs, style bibles, character versions, outputs), so a change in quality can be traced back to the
 * prompt that caused it. Change the text → bump the version.
 *
 * Layout of every system prompt (prompt caching):
 *
 *   [STATIC  role, rules, schema, few-shots]   ← identical on every call: cached by the provider
 *   PROMPT_SPLIT
 *   [DYNAMIC project state, style bible, cast, memory slice]
 *
 * The user's own words never go into the system prompt: they go into the user turn, fenced with dataBlock().
 * Pure module (no I/O).
 */

/** Separates the static, cacheable part of a system prompt from the per-call part. */
export const PROMPT_SPLIT = "\n<<DYNAMIC>>\n";

export interface PromptDef {
  id: string;
  version: number;
  /** the static part of the system prompt */
  system: string;
}

/** "shot-spec@2": stored with every output made with the prompt */
export const promptTag = (p: Pick<PromptDef, "id" | "version">) => `${p.id}@${p.version}`;

export const definePrompt = (p: PromptDef): Readonly<PromptDef> => Object.freeze({ ...p });

/** The full system prompt: the static part, then (when there is one) the dynamic part after PROMPT_SPLIT. */
export const composeSystem = (staticPart: string, dynamicPart?: string | null) => (dynamicPart?.trim() ? `${staticPart}${PROMPT_SPLIT}${dynamicPart}` : staticPart);

/** [static, dynamic] of a composed system prompt (dynamic is "" when there is none). */
export function splitSystem(system: string): [string, string] {
  const at = system.indexOf(PROMPT_SPLIT);
  return at < 0 ? [system, ""] : [system.slice(0, at), system.slice(at + PROMPT_SPLIT.length)];
}

/** For providers without explicit cache blocks: the same text, with the split marker as a blank line. */
export const flattenSystem = (system: string) => {
  const [s, d] = splitSystem(system);
  return d ? `${s}\n\n${d}` : s;
};
