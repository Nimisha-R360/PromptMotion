import type { AdminAccount, AdminAgents, AdminOverview, AdminUsers, AiModel, CreditLimits, CreditStatus, ModelKind, ProviderKey, PublicModel, TokenLimit } from "@backend/lib/admin/types";
import type { LlmEffort, LlmProvider, LlmSettings } from "@/lib/api";

/**
 * The admin console's API client. Admin requests carry the session token from signing in (kept in this tab's
 * sessionStorage only, so it is gone when the tab closes).
 */
const TOKEN_KEY = "pm:admin-token";
export const adminToken = {
  get: () => sessionStorage.getItem(TOKEN_KEY) ?? "",
  set: (t: string) => (t ? sessionStorage.setItem(TOKEN_KEY, t) : sessionStorage.removeItem(TOKEN_KEY)),
};

export class AdminError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      cache: "no-store",
      headers: { ...(init.body ? { "content-type": "application/json" } : {}), "x-admin-token": adminToken.get(), ...init.headers },
    });
  } catch {
    throw new AdminError(0, "offline", "Can't reach the server. Check that the backend is running.");
  }
  if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T;
  const body = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
  throw new AdminError(res.status, body?.error?.code ?? "error", body?.error?.message ?? `Request failed (${res.status})`);
}

const send = (method: string, body?: unknown) => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });

export type ModelInput = { kind: ModelKind; provider: string; modelId: string; name: string; enabled?: boolean; inputPrice?: number | null; cachedPrice?: number | null; outputPrice?: number | null };
export type ModelPatch = Partial<Pick<AiModel, "name" | "enabled" | "inputPrice" | "cachedPrice" | "outputPrice">>;
export type LimitInput = { scope: TokenLimit["scope"]; target: string | null; period: TokenLimit["period"]; maxTokens: number };

export const adminApi = {
  session: () => call<{ ok: true; email: string; mustChangePassword: boolean; canChangePassword: boolean }>("/api/admin/session"),
  login: (email: string, password: string) => call<{ token: string; email: string; expiresAt: string; mustChangePassword: boolean }>("/api/admin/login", send("POST", { email, password })),
  /** your own password (your other sessions are signed out) */
  changePassword: (current: string, next: string) => call<void>("/api/admin/password", send("POST", { current, next })),
  admins: () => call<{ data: AdminAccount[] }>("/api/admin/admins").then((r) => r.data),
  /** a new admin with a temporary password: they choose their own when they first sign in */
  addAdmin: (email: string, password: string) => call<{ data: AdminAccount[] }>("/api/admin/admins", send("POST", { email, password })).then((r) => r.data),
  removeAdmin: (id: string) => call<{ data: AdminAccount[] }>(`/api/admin/admins/${encodeURIComponent(id)}`, send("DELETE")).then((r) => r.data),
  saveCreditLimits: (limits: CreditLimits) => call<CreditStatus>("/api/admin/credits", send("PUT", limits)),
  logout: () => call<void>("/api/admin/logout", send("POST")),
  overview: (days: number) => call<AdminOverview>(`/api/admin/overview?days=${days}`),
  users: (days: number) => call<AdminUsers>(`/api/admin/users?days=${days}`),
  models: () => call<{ data: AiModel[] }>("/api/admin/models").then((r) => r.data),
  addModel: (m: ModelInput) => call<AiModel>("/api/admin/models", send("POST", m)),
  updateModel: (id: string, patch: ModelPatch) => call<AiModel>(`/api/admin/models/${encodeURIComponent(id)}`, send("PATCH", patch)),
  deleteModel: (id: string) => call<void>(`/api/admin/models/${encodeURIComponent(id)}`, send("DELETE")),
  limits: () => call<{ data: TokenLimit[] }>("/api/admin/limits").then((r) => r.data),
  addLimit: (l: LimitInput) => call<TokenLimit>("/api/admin/limits", send("POST", l)),
  updateLimit: (id: string, patch: { maxTokens?: number; enabled?: boolean }) => call<TokenLimit>(`/api/admin/limits/${id}`, send("PATCH", patch)),
  deleteLimit: (id: string) => call<void>(`/api/admin/limits/${id}`, send("DELETE")),
  keys: () => call<{ data: ProviderKey[] }>("/api/admin/keys").then((r) => r.data),
  saveKey: (provider: string, apiKey: string) => call<{ data: ProviderKey[] }>("/api/admin/keys", send("PATCH", { provider, apiKey })).then((r) => r.data),
  /** the agents' model (validated with a real request for cloud models) */
  setAgent: (body: { provider: LlmProvider; model?: string; effort?: LlmEffort }) => call<LlmSettings>("/api/admin/agent", send("PATCH", body)),
  /** Agents tab: the agents' flow, each one's model, and what each kind can be set to */
  agents: () => call<AdminAgents>("/api/admin/agents"),
  /** one agent's own model (a cloud model is checked with a real request first), or back to its default */
  setAgentModel: (id: string, body: { provider: string; model: string } | { reset: true }) => call<AdminAgents>("/api/admin/agents", send("PATCH", { id, ...body })),
};

/** The enabled models of the catalog (public: what the studio's pickers offer). */
export const fetchModels = (kind?: ModelKind) =>
  fetch(`/api/models${kind ? `?kind=${kind}` : ""}`, { cache: "no-store" })
    .then((r) => (r.ok ? (r.json() as Promise<{ data: PublicModel[] }>) : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((r) => r.data);
