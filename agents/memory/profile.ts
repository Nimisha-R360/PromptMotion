import "server-only";
import { activeCloud } from "@agents/llm-providers";

/**
 * How much memory the agent gets, per model class. One place for every memory limit, so the local 3B model keeps a
 * short, focused prompt and cloud models (Claude / ChatGPT / Groq) get the larger context they can use.
 */
export interface MemoryProfile {
  kind: "local" | "cloud";
  /** recent messages replayed to the model each turn (short-term memory) */
  window: number;
  /** long-term memories recalled per turn */
  maxMemories: number;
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

const LOCAL: MemoryProfile = {
  kind: "local",
  window: 10,
  maxMemories: 6,
  memoryChars: 600,
  summaryChars: 500,
  // the local model serves one request at a time: background LLM work would delay the user's next turn
  llmExtraction: false,
  llmSummary: false,
  embedBudgetMs: 250,
};

const CLOUD: MemoryProfile = {
  kind: "cloud",
  window: 30,
  maxMemories: 20,
  memoryChars: 2_400,
  summaryChars: 1_400,
  llmExtraction: process.env.MEMORY_LLM_EXTRACTION !== "off",
  llmSummary: true,
  embedBudgetMs: 400,
};

export async function memoryProfile(): Promise<MemoryProfile> {
  return (await activeCloud()) ? CLOUD : LOCAL;
}
