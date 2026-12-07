import "server-only";
import { exec, one, query } from "@/lib/db";
import type { AiModel, ModelKind, PublicModel } from "./types";

/**
 * The model catalog (table ai_models): what the studio's pickers offer, which models the agents may call, and the
 * prices usage is costed at. Edited in the admin console; read with a short cache (cleared on every change).
 */

interface Row {
  id: string;
  kind: ModelKind;
  provider: string;
  model_id: string;
  name: string;
  enabled: boolean;
  input_price: number | null;
  cached_price: number | null;
  output_price: number | null;
  sort: number;
  created_at: string;
  updated_at: string;
}

const COLS = `id, kind, provider, model_id, name, enabled, input_price::float8 AS input_price, cached_price::float8 AS cached_price,
  output_price::float8 AS output_price, sort, created_at, updated_at`;

const map = (r: Row): AiModel => ({
  id: r.id,
  kind: r.kind,
  provider: r.provider,
  modelId: r.model_id,
  name: r.name,
  enabled: r.enabled,
  inputPrice: r.input_price,
  cachedPrice: r.cached_price,
  outputPrice: r.output_price,
  sort: r.sort,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const TTL_MS = 5_000;
const g = globalThis as { __pmCatalog?: { at: number; models: AiModel[] } | null };

/** Every model (cached for a few seconds). */
export async function allModels(): Promise<AiModel[]> {
  const c = g.__pmCatalog;
  if (c && Date.now() - c.at < TTL_MS) return c.models;
  const models = (await query<Row>(`SELECT ${COLS} FROM ai_models ORDER BY kind, sort, name`)).map(map);
  g.__pmCatalog = { at: Date.now(), models };
  return models;
}
const invalidate = () => (g.__pmCatalog = null);

/** Enabled models for the studio's pickers. */
export async function publicModels(kind?: ModelKind): Promise<PublicModel[]> {
  return (await allModels())
    .filter((m) => m.enabled && (!kind || m.kind === kind))
    .map(({ id, kind, provider, modelId, name }) => ({ id, kind, provider, modelId, name }));
}

/** The catalog entry for a language model the agents call (null: not in the catalog). */
export async function findLlm(provider: string, modelId: string): Promise<AiModel | null> {
  return (await allModels()).find((m) => m.kind === "llm" && m.provider === provider && m.modelId === modelId) ?? null;
}

/** Is an image / video model id enabled in the catalog (what a project may pick)? */
export async function isMediaModelEnabled(kind: "image" | "video", modelId: string): Promise<boolean> {
  return (await allModels()).some((m) => m.kind === kind && m.modelId === modelId && m.enabled);
}

export const modelKey = (kind: ModelKind, provider: string, modelId: string) => `${kind}:${provider}:${modelId}`;

export interface ModelInput {
  kind: ModelKind;
  provider: string;
  modelId: string;
  name: string;
  enabled?: boolean;
  inputPrice?: number | null;
  cachedPrice?: number | null;
  outputPrice?: number | null;
}

export class CatalogError extends Error {}

export async function createModel(m: ModelInput): Promise<AiModel> {
  const id = modelKey(m.kind, m.provider, m.modelId);
  const next = await one<{ n: number }>(`SELECT coalesce(max(sort), 0) + 1 AS n FROM ai_models WHERE kind = $1`, [m.kind]);
  const n = await exec(
    `INSERT INTO ai_models (id, kind, provider, model_id, name, enabled, input_price, cached_price, output_price, sort)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
    [id, m.kind, m.provider, m.modelId, m.name, m.enabled ?? true, m.inputPrice ?? null, m.cachedPrice ?? null, m.outputPrice ?? null, next?.n ?? 0],
  );
  invalidate();
  if (!n) throw new CatalogError(`${m.name} (${m.provider} · ${m.modelId}) is already in the catalog.`);
  return (await allModels()).find((x) => x.id === id)!;
}

export async function updateModel(id: string, patch: Partial<Pick<AiModel, "name" | "enabled" | "inputPrice" | "cachedPrice" | "outputPrice">>): Promise<AiModel | null> {
  const cols = { name: "name", enabled: "enabled", inputPrice: "input_price", cachedPrice: "cached_price", outputPrice: "output_price" } as const;
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const [k, col] of Object.entries(cols)) {
    const v = patch[k as keyof typeof patch];
    if (v === undefined) continue;
    vals.push(v);
    sets.push(`${col} = $${vals.length}`);
  }
  if (sets.length) {
    vals.push(id);
    await exec(`UPDATE ai_models SET ${sets.join(", ")}, updated_at = now() WHERE id = $${vals.length}`, vals);
    invalidate();
  }
  return (await allModels()).find((x) => x.id === id) ?? null;
}

export async function deleteModel(id: string): Promise<boolean> {
  const n = await exec(`DELETE FROM ai_models WHERE id = $1`, [id]);
  invalidate();
  return n > 0;
}
