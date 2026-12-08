/** Model usage shapes shared by the agents (agents/usage.ts), the API and the studio. */

/** What a model call was for. */
export type UsagePurpose = "director" | "outline" | "design" | "narration" | "film" | "memory" | "key-check" | "other";

/** One prompt's usage (every model call it made), saved on the reply as `meta.usage`. */
export interface PromptUsage {
  provider: string;
  model: string;
  calls: number;
  /** prompt tokens, cached ones included */
  input: number;
  cached: number;
  /** answer tokens, reasoning included */
  output: number;
  total: number;
  costUsd: number;
  /** credit left right after this prompt (null: local model, or no starting credit set) */
  leftUsd: number | null;
  /** some calls used a model missing from the price list: the cost is an estimate */
  estimate: boolean;
}

/** Totals for the selected provider, since the starting credit was set (or ever, without one). */
export interface UsageSummary {
  provider: string;
  model: string;
  /** the starting credit the user entered (USD) and when, or null */
  credit: { usd: number; since: string } | null;
  spentUsd: number;
  leftUsd: number | null;
  calls: number;
  /** prompts (chat messages, redesigns …) the calls belong to */
  prompts: number;
  tokens: { input: number; cached: number; output: number; total: number };
  today: { tokens: number; spentUsd: number };
  byPurpose: { purpose: UsagePurpose; tokens: number; spentUsd: number }[];
  estimate: boolean;
  /** what's left, in tokens at the average price per token so far (null until there is usage) */
  estTokensLeft: number | null;
  /** what's left, in prompts at the average cost per prompt so far (null until there is usage) */
  estPromptsLeft: number | null;
}
