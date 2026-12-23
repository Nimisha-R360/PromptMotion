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
  /** the kie.ai credit limits and what the team has used of them */
  credits: CreditStatus;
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
  /** how long the balance lasts at the recent rate: credits a day over the last `basisDays` (up to 7) days */
  runway: { perDay: number; basisDays: number; days: number | null };
  today: MediaTotals;
  month: MediaTotals;
  range: MediaTotals;
  /** the range's spending split by feature: always all four, in this order */
  byFeature: ({ feature: MediaFeature } & MediaTotals)[];
  byModel: ({ kind: MediaUsageKind; model: string; name: string | null } & MediaTotals)[];
  /** models with failed or refused requests in the range, the most problems first */
  problems: MediaProblems[];
  /** `refused`: failed before kie.ai started a task (nothing charged) */
  recent: { id: string; at: string; kind: MediaUsageKind; model: string; status: MediaUsageStatus; refused: boolean; credits: number; seconds: number | null; elapsedMs: number; error: string | null }[];
}

/** One model's problems: refused (kie.ai didn't start it: a bad request, blocked prompt, no key or no credits) and
 *  failed (started but didn't finish), out of every request; with the latest error. */
export interface MediaProblems {
  kind: MediaUsageKind;
  model: string;
  name: string | null;
  requests: number;
  refused: number;
  failed: number;
  lastError: string | null;
  lastAt: string;
}

/** what a kie.ai cost was for: slide pictures and clips; character and product pictures; AI pictures; AI videos */
export type MediaFeature = "slides" | "characters" | "pictures" | "videos";
export const MEDIA_FEATURES: MediaFeature[] = ["slides", "characters", "pictures", "videos"];

/** what a kie.ai task made: pictures, videos, or voices (AI videos' narration) */
export type MediaUsageKind = "image" | "video" | "audio";
/** running: started, its credits are the estimate until kie.ai reports the real cost */
export type MediaUsageStatus = "running" | "success" | "failed" | "cancelled";

/** kie.ai credit limits (null: no limit). Running tasks count at their estimate. */
export interface CreditLimits {
  /** everyone together */
  teamDay: number | null;
  teamMonth: number | null;
  /** each person (the same limit for everyone) */
  personDay: number | null;
  personMonth: number | null;
  /** one AI video or set of AI pictures, all its steps and redos together */
  perVideo: number | null;
  /** warn (in the console and on the balance card) when the kie.ai balance is below this */
  lowBalance: number | null;
}

export interface CreditStatus {
  limits: CreditLimits;
  /** credits the team has used today / this month */
  teamDay: number;
  teamMonth: number;
  /** the most one person has used today / this month (null: nobody yet) */
  topPersonDay: { name: string; credits: number } | null;
  topPersonMonth: { name: string; credits: number } | null;
  /** the balance is below `limits.lowBalance` */
  low: boolean;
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

/** the shortest admin password allowed */
export const MIN_ADMIN_PASSWORD = 10;

/** Someone who can sign in to the admin console. */
export interface AdminAccount {
  id: string;
  email: string;
  createdAt: string;
  lastLoginAt: string | null;
  /** hasn't chosen their own password yet */
  mustChangePassword: boolean;
}

// ───────────── Agents tab: the agents' flow and each agent's model ─────────────

/** A model an agent can be set to: a language model (local or cloud), a vision model, or an image / video model. */
export interface AgentModelOption {
  provider: string;
  modelId: string;
  name: string;
}

/** One agent of the flow (lib/agent-registry.ts), with the model it runs on. */
export interface AdminAgent {
  id: string;
  name: string;
  kind: "llm" | "vision" | "image" | "video" | "step";
  layer: "api" | "service" | "subagent" | "memory";
  service?: "character" | "video" | "film";
  role: string;
  /** what runs when no model is chosen: selected · aux · vision · media · none */
  defaultModel: "selected" | "aux" | "vision" | "media" | "none";
  /** the agents it hands its work to */
  next: string[];
  /** the admin's choice for this agent (null: its default) */
  choice: { provider: string; model: string } | null;
  /** what it runs on right now (null: nothing, e.g. no model that can see is set up, or a step with no model) */
  effective: { provider: string; model: string } | null;
}

export interface AdminAgents {
  agents: AdminAgent[];
  /** what each kind of agent can be set to (only providers with an API key; enabled catalog models) */
  options: { llm: AgentModelOption[]; vision: AgentModelOption[]; image: AgentModelOption[]; video: AgentModelOption[] };
}
