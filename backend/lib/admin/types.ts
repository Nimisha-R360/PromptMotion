/** Admin console shapes, shared by the API (backend/app/api/admin) and the admin page. */

export type ModelKind = "llm" | "image" | "video";
export const MODEL_KINDS: ModelKind[] = ["llm", "image", "video"];

/** Language-model providers the agents can call (others are image / video vendors). */
export const LLM_PROVIDER_IDS = ["anthropic", "openai", "groq"] as const;

/** One model in the catalog. */
export interface AiModel {
  id: string;
  kind: ModelKind;
  provider: string;
  /** the id the provider's API uses */
  modelId: string;
  name: string;
  enabled: boolean;
  /** USD per 1M tokens (language models; null: not priced — cost is estimated) */
  inputPrice: number | null;
  cachedPrice: number | null;
  outputPrice: number | null;
  sort: number;
  createdAt: string;
  updatedAt: string;
}

/** What the studio's pickers see (enabled models only, no prices). */
export interface PublicModel {
  id: string;
  kind: ModelKind;
  provider: string;
  modelId: string;
  name: string;
}

export type LimitScope = "global" | "provider" | "model";
export type LimitPeriod = "day" | "month";

/** A token cap, with what has been used of it in the current period. */
export interface TokenLimit {
  id: string;
  scope: LimitScope;
  /** provider or model id (null for global) */
  target: string | null;
  period: LimitPeriod;
  maxTokens: number;
  enabled: boolean;
  /** tokens used in the current period */
  used: number;
  /** when the current period ends (the count starts again) */
  resetsAt: string;
}

/** An API key slot: language-model providers (validated, used by the agents) and image / video vendors. */
export interface ProviderKey {
  provider: string;
  name: string;
  kind: "llm" | "media";
  hasKey: boolean;
  /** the key comes from a server environment variable (can't be removed here) */
  fromEnv: boolean;
  /** media vendors: no generator calls this vendor yet — the key is kept for when one does */
  connected: boolean;
}

export interface UsageTotals {
  calls: number;
  input: number;
  cached: number;
  output: number;
  tokens: number;
  costUsd: number;
}

export interface AdminOverview {
  days: number;
  today: UsageTotals;
  month: UsageTotals;
  range: UsageTotals;
  /** one entry per day of the range (oldest first), days without calls included */
  daily: { day: string; tokens: number; input: number; output: number; costUsd: number; calls: number }[];
  byModel: { provider: string; model: string; name: string | null; calls: number; tokens: number; costUsd: number; estimate: boolean }[];
  byPurpose: { purpose: string; calls: number; tokens: number; costUsd: number }[];
  recent: { id: string; at: string; provider: string; model: string; purpose: string; input: number; output: number; costUsd: number; projectId: string | null }[];
  limits: TokenLimit[];
  agent: { provider: string; model: string; effort: string | null };
  /** image / video generations on Kie.ai (table media_usage) and the account's live credit balance */
  media: MediaOverview;
}

/** Generations counted: attempts, of which succeeded / failed, and the Kie.ai credits they consumed. */
export interface MediaTotals {
  generations: number;
  succeeded: number;
  failed: number;
  credits: number;
}

export interface MediaOverview {
  /** the Kie.ai balance right now (null when it can't be read: `creditsError` says why) */
  credits: number | null;
  creditsError?: string;
  today: MediaTotals;
  month: MediaTotals;
  range: MediaTotals;
  byModel: ({ kind: "image" | "video"; model: string; name: string | null } & MediaTotals)[];
  recent: { id: string; at: string; kind: "image" | "video"; model: string; status: "success" | "failed" | "cancelled"; credits: number; seconds: number | null; elapsedMs: number; error: string | null }[];
}

/** Usage counted for one user: language-model tokens (and their cost) and Kie.ai generations. */
export interface UserUsage {
  calls: number;
  tokens: number;
  input: number;
  output: number;
  costUsd: number;
  generations: number;
  credits: number;
}

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  lastLoginAt: string | null;
  /** the user's latest model call or generation */
  lastActiveAt: string | null;
  projects: number;
  today: UserUsage;
  month: UserUsage;
  /** the selected range (last `days` days) */
  range: UserUsage;
  /** tokens per purpose in the range (what the user's tokens went to) */
  byPurpose: { purpose: string; tokens: number; calls: number }[];
}

export interface AdminUsers {
  days: number;
  users: AdminUser[];
  /** usage no user can be named for: projects made before accounts were on the server, or used signed out */
  unattributed: UserUsage;
}
