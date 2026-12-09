import "server-only";
import { nanoid } from "nanoid";
import { exec, one, query, tx } from "@/lib/db";
import { estimateMediaCredits } from "@/lib/media-models";
import type { Shot, ShotAspect, ShotMediaKind, ShotMode, ShotQuality, ShotSpecView, ShotStatus, Take } from "@/lib/shot-types";

/**
 * Data layer · scenes, shots, takes (AgentDesign/05). Only the shot service (agents/services/video/shots.ts) and the
 * shot routes write here. Takes are append-only: a take row is never changed, only soft-deleted.
 */

interface ShotRow {
  id: string;
  project_id: string;
  scene_id: string | null;
  position: number;
  media_kind: ShotMediaKind;
  mode: ShotMode;
  raw_prompt: string;
  exact: boolean;
  spec: ShotSpecView | null;
  spec_source: Shot["specSource"];
  spec_prompt_version: string | null;
  compiled_prompt: string | null;
  first_frame: string | null;
  last_frame: string | null;
  seconds: string | null;
  aspect: ShotAspect;
  model: string | null;
  quality: ShotQuality;
  status: ShotStatus;
  chosen_take_id: string | null;
  rejected_credits: string;
  last_error: string | null;
  job_id: string | null;
  created_at: string;
}

interface TakeRow {
  id: string;
  shot_id: string;
  project_id: string;
  asset_ref: string;
  mime: string | null;
  seed: number | null;
  provider: string | null;
  model: string | null;
  seconds: string | null;
  request: { prompt?: string } | null;
  critic: Take["critic"];
  credits: string;
  credits_estimated: boolean;
  created_at: string;
}

export const takeUrl = (projectId: string, ref: string) => `/api/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(ref.replace(/^asset:/, ""))}`;

function toTake(r: TakeRow): Take {
  return {
    id: r.id,
    shotId: r.shot_id,
    ref: r.asset_ref,
    url: takeUrl(r.project_id, r.asset_ref),
    mime: r.mime,
    seed: r.seed,
    provider: r.provider,
    model: r.model,
    seconds: r.seconds == null ? null : Number(r.seconds),
    prompt: r.request?.prompt ?? null,
    credits: Number(r.credits),
    creditsEstimated: r.credits_estimated,
    critic: r.critic,
    createdAt: r.created_at,
  };
}

/** The models a project uses per media kind (a shot without its own model uses these). */
export type ProjectModels = Record<ShotMediaKind, string>;

function toShot(r: ShotRow, number: number, takes: Take[], models: ProjectModels): Shot {
  const model = r.model ?? models[r.media_kind];
  const seconds = r.seconds == null ? null : Number(r.seconds);
  return {
    id: r.id,
    number,
    kind: r.media_kind,
    mode: r.mode,
    rawPrompt: r.raw_prompt,
    exact: r.exact,
    spec: r.spec,
    specSource: r.spec_source,
    compiledPrompt: r.compiled_prompt,
    firstFrame: r.first_frame,
    lastFrame: r.last_frame,
    seconds,
    aspect: r.aspect,
    model,
    modelIsDefault: r.model == null,
    quality: r.quality,
    status: r.status,
    chosenTakeId: r.chosen_take_id,
    lastError: r.last_error,
    jobId: r.job_id,
    takes,
    // the takes plus attempts the critic rejected (those were paid for too)
    spent: Math.round((takes.reduce((s, t) => s + t.credits, 0) + Number(r.rejected_credits ?? 0)) * 10) / 10,
    estimatePerTake: estimateMediaCredits(r.media_kind, model, seconds ?? undefined, r.quality),
    createdAt: r.created_at,
  };
}

/** The project's shots (numbered 1…n in order), each with its takes (oldest first). */
export async function listShots(projectId: string, models: ProjectModels): Promise<Shot[]> {
  const rows = await query<ShotRow>(`SELECT * FROM shots WHERE project_id = $1 AND deleted_at IS NULL ORDER BY position, created_at`, [projectId]);
  if (!rows.length) return [];
  const takes = await query<TakeRow>(
    `SELECT * FROM takes WHERE shot_id = ANY($1::text[]) AND deleted_at IS NULL ORDER BY created_at, id`,
    [rows.map((r) => r.id)],
  );
  const byShot = new Map<string, Take[]>();
  for (const t of takes) byShot.set(t.shot_id, [...(byShot.get(t.shot_id) ?? []), toTake(t)]);
  return rows.map((r, i) => toShot(r, i + 1, byShot.get(r.id) ?? [], models));
}

export async function getShot(projectId: string, shotId: string, models: ProjectModels): Promise<Shot | null> {
  return (await listShots(projectId, models)).find((s) => s.id === shotId) ?? null;
}

/** "shot 3" → its id (null when there is no such shot). */
export async function shotIdByNumber(projectId: string, n: number): Promise<string | null> {
  const r = await one<{ id: string }>(`SELECT id FROM shots WHERE project_id = $1 AND deleted_at IS NULL ORDER BY position, created_at OFFSET $2 LIMIT 1`, [projectId, Math.max(0, n - 1)]);
  return r?.id ?? null;
}

export interface NewShot {
  kind: ShotMediaKind;
  mode: ShotMode;
  rawPrompt: string;
  exact?: boolean;
  firstFrame?: string | null;
  lastFrame?: string | null;
  seconds?: number | null;
  aspect?: ShotAspect;
  model?: string | null;
  quality?: ShotQuality;
  sceneId?: string | null;
}

export async function insertShot(projectId: string, s: NewShot): Promise<string> {
  const id = `sh_${nanoid(12)}`;
  await exec(
    `INSERT INTO shots (id, project_id, scene_id, position, media_kind, mode, raw_prompt, exact, first_frame, last_frame, seconds, aspect, model, quality)
     VALUES ($1, $2, $3, COALESCE((SELECT max(position) + 1 FROM shots WHERE project_id = $2), 0), $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [id, projectId, s.sceneId ?? null, s.kind, s.mode, s.rawPrompt, !!s.exact, s.firstFrame ?? null, s.lastFrame ?? null, s.seconds ?? null, s.aspect ?? "16:9", s.model ?? null, s.quality ?? "fast"],
  );
  return id;
}

export interface ShotPatch {
  rawPrompt?: string;
  exact?: boolean;
  spec?: ShotSpecView | null;
  specSource?: Shot["specSource"];
  specPromptVersion?: string | null;
  compiledPrompt?: string | null;
  firstFrame?: string | null;
  lastFrame?: string | null;
  seconds?: number | null;
  aspect?: ShotAspect;
  model?: string | null;
  quality?: ShotQuality;
  status?: ShotStatus;
  chosenTakeId?: string | null;
  lastError?: string | null;
  jobId?: string | null;
}

const COLUMNS: Record<keyof ShotPatch, string> = {
  rawPrompt: "raw_prompt",
  exact: "exact",
  spec: "spec",
  specSource: "spec_source",
  specPromptVersion: "spec_prompt_version",
  compiledPrompt: "compiled_prompt",
  firstFrame: "first_frame",
  lastFrame: "last_frame",
  seconds: "seconds",
  aspect: "aspect",
  model: "model",
  quality: "quality",
  status: "status",
  chosenTakeId: "chosen_take_id",
  lastError: "last_error",
  jobId: "job_id",
};

export async function updateShot(shotId: string, patch: ShotPatch): Promise<void> {
  const keys = (Object.keys(patch) as (keyof ShotPatch)[]).filter((k) => patch[k] !== undefined);
  if (!keys.length) return;
  const sets = keys.map((k, i) => `${COLUMNS[k]} = $${i + 2}${k === "spec" ? "::jsonb" : ""}`);
  const values = keys.map((k) => (k === "spec" ? (patch.spec == null ? null : JSON.stringify(patch.spec)) : patch[k]));
  await exec(`UPDATE shots SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`, [shotId, ...values]);
}

/** The raw row (service use: what a generation job reads). */
export async function shotRow(shotId: string) {
  return one<ShotRow>(`SELECT * FROM shots WHERE id = $1 AND deleted_at IS NULL`, [shotId]);
}

/** Attempts the critic rejected still cost credits: counted on the shot. */
export async function addRejectedCredits(shotId: string, credits: number): Promise<void> {
  if (credits > 0) await exec(`UPDATE shots SET rejected_credits = rejected_credits + $2 WHERE id = $1`, [shotId, credits]);
}

export async function deleteShot(projectId: string, shotId: string): Promise<boolean> {
  return (await exec(`UPDATE shots SET deleted_at = now() WHERE id = $1 AND project_id = $2 AND deleted_at IS NULL`, [shotId, projectId])) > 0;
}

export interface NewTake {
  shotId: string;
  projectId: string;
  ref: string;
  mime: string;
  seed: number | null;
  provider: string;
  model: string;
  seconds: number | null;
  request: Record<string, unknown>;
  compilerVersion: string;
  promptVersions: Record<string, string>;
  critic: Take["critic"];
  credits: number;
  creditsEstimated: boolean;
  jobId: string | null;
  idempotencyKey: string;
}

/** Add a take (once per idempotency key: a resumed job finds the take it already made). */
export async function insertTake(t: NewTake): Promise<{ id: string; created: boolean }> {
  const id = `tk_${nanoid(12)}`;
  const row = await one<{ id: string }>(
    `INSERT INTO takes (id, shot_id, project_id, asset_ref, mime, seed, provider, model, seconds, request, compiler_version, prompt_versions, critic, credits, credits_estimated, job_id, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12::jsonb, $13::jsonb, $14, $15, $16, $17)
     ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [id, t.shotId, t.projectId, t.ref, t.mime, t.seed, t.provider, t.model, t.seconds, JSON.stringify(t.request), t.compilerVersion, JSON.stringify(t.promptVersions), JSON.stringify(t.critic), t.credits, t.creditsEstimated, t.jobId, t.idempotencyKey],
  );
  if (row) return { id: row.id, created: true };
  return { id: (await one<{ id: string }>(`SELECT id FROM takes WHERE idempotency_key = $1`, [t.idempotencyKey]))!.id, created: false };
}

export async function takeById(projectId: string, takeId: string) {
  return one<TakeRow>(`SELECT * FROM takes WHERE id = $1 AND project_id = $2 AND deleted_at IS NULL`, [takeId, projectId]);
}

/** Choose the take a shot uses (free; not an approval). */
export async function chooseTake(projectId: string, shotId: string, takeId: string): Promise<boolean> {
  return tx(async (db) => {
    const ok = await one(`SELECT 1 FROM takes WHERE id = $1 AND shot_id = $2 AND project_id = $3 AND deleted_at IS NULL`, [takeId, shotId, projectId], db);
    if (!ok) return false;
    await exec(`UPDATE shots SET chosen_take_id = $2, status = CASE WHEN status = 'approved' THEN 'review' ELSE status END, updated_at = now() WHERE id = $1`, [shotId, takeId], db);
    return true;
  });
}

/** The user's Approve button: this take is the shot's final one. */
export async function approveTake(projectId: string, shotId: string, takeId: string): Promise<boolean> {
  return tx(async (db) => {
    const ok = await one(`SELECT 1 FROM takes WHERE id = $1 AND shot_id = $2 AND project_id = $3 AND deleted_at IS NULL`, [takeId, shotId, projectId], db);
    if (!ok) return false;
    await exec(`UPDATE shots SET chosen_take_id = $2, status = 'approved', updated_at = now() WHERE id = $1`, [shotId, takeId], db);
    return true;
  });
}

/**
 * Keep the motion scenes (one per slide) and their timeline items in step with the slides: new slides get a scene,
 * positions follow the slide order. (Removed slides take their scene with them: ON DELETE CASCADE.)
 */
export async function syncScenes(projectId: string): Promise<void> {
  await exec(
    `INSERT INTO scenes (id, project_id, position, title, kind, slide_id)
     SELECT 'sc_' || s.id, s.project_id, s.idx, left(coalesce(s.spec->>'title', s.brief->>'title', ''), 200), 'motion', s.id
       FROM slides s WHERE s.project_id = $1
     ON CONFLICT (slide_id) DO UPDATE SET position = excluded.position, title = excluded.title`,
    [projectId],
  );
  await exec(
    `INSERT INTO timeline_items (id, project_id, position, kind, scene_id)
     SELECT 'ti_' || sc.slide_id, sc.project_id, sc.position, 'motion_scene', sc.id FROM scenes sc WHERE sc.project_id = $1 AND sc.kind = 'motion'
     ON CONFLICT (scene_id) DO UPDATE SET position = excluded.position`,
    [projectId],
  );
}
