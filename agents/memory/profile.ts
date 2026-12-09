import "server-only";
import { activeCloud } from "@agents/llm-providers";

/**
 * How much memory the agent gets, per model class. One place for every memory limit.
 *
 *  - CLOUD is the production profile (Claude is the production model; ChatGPT / Groq use it too): a larger window
 *    and memory budget, and more standing rules kept in force, because a longer prompt is cheap and it follows them.
 *  - LOCAL is for development on the local 3B model only: a short, focused prompt.
 *
 * Recall is relevance-first in both (backend/lib/data/memory.ts recallMemories): only memories that match the message
 * are recalled, plus a few standing rules in their own slots. The relevance floors belong to the embedding model
 * (backend/lib/memory/embeddings.ts relevanceFloor), so switching the chat model never needs recalibration; the
 * profile only sets how much of what matches the model gets.
 */
export interface MemoryProfile {
  kind: "local" | "cloud";
  /** recent messages replayed to the model each turn (short-term memory), at most */
  window: number;
  /** …and at most about this many characters of them (memory/window.ts: trimmed in steps, for the prompt cache) */
  windowChars: number;
  /** long-term memories recalled per turn because they match the message (at most) */
  maxMemories: number;
  /** a match must also reach this share of the best match's relevance (0 = keep every match above the floor) */
  relativeCutoff: number;
  /** standing rules (explicit, constraint, avoid) kept in the prompt in their own slots even when they don't match */
  rules: number;
  /** character budget of the MEMORY block in the prompt */
  memoryChars: number;
  /** character budget of the rolling summary */
  summaryChars: number;
  /** distil long-term memories from each turn with the provider's cheaper model (background job) */
  llmExtraction: boolean;
  /** write the rolling summary with the cheaper model (otherwise a compact deterministic digest) */
  llmSummary: boolean;
  /** time the read path may spend embedding the message before recalling without a vector */
  embedBudgetMs: number;
}

/** development only (local 3B model) */
const LOCAL: MemoryProfile = {
  kind: "local",
  window: 10,
  windowChars: 6_000,
  maxMemories: 6,
  // a 3B model is confused by noise: only matches close to the best one
  relativeCutoff: 0.6,
  rules: 2,
  memoryChars: 600,
  summaryChars: 500,
  // the local model serves one request at a time: background LLM work would delay the user's next turn
  llmExtraction: false,
  llmSummary: false,
  embedBudgetMs: 250,
};

/** production (Claude) */
const CLOUD: MemoryProfile = {
  kind: "cloud",
  window: 30,
  // ≈ 15K tokens of conversation, cached after its first turn: long tool outputs can't crowd out the rest
  windowChars: 60_000,
  maxMemories: 20,
  // Claude uses extra context well: every memory above the floor, up to 20
  relativeCutoff: 0,
  // a long prompt is cheap for Claude and it follows many rules reliably
  rules: 6,
  memoryChars: 2_400,
  summaryChars: 1_400,
  llmExtraction: process.env.MEMORY_LLM_EXTRACTION !== "off",
  llmSummary: true,
  embedBudgetMs: 400,
};

/** both profiles, by model class (tests check retrieval under each) */
export const MEMORY_PROFILES = { local: LOCAL, cloud: CLOUD } as const;

export async function memoryProfile(): Promise<MemoryProfile> {
  return (await activeCloud()) ? CLOUD : LOCAL;
}
