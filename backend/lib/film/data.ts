import "server-only";
import fs from "node:fs";
import path from "node:path";
import { nanoid } from "nanoid";
import { DATA_DIR, exec, one, query, tx } from "@/lib/db";
import type { MediaFeature } from "@/lib/admin/types";
import { normalizePlan } from "./plan";
import {
  aspectsOf,
  DEFAULT_FILM_SETTINGS,
  ELEVENLABS_VOICES,
  FILM_STYLE_IDS,
  IMAGE_MODEL_IDS,
  stagesOf,
  VIDEO_MODEL_IDS,
  type Film,
  type FilmAspect,
  type FilmChatMessage,
  type FilmCheck,
  type FilmCheckIssue,
  type FilmContinuity,
  type FilmContinuityIssue,
  type FilmItem,
  type FilmItemKind,
  type FilmKind,
  type FilmPlan,
  type FilmSettings,
  type FilmSpend,
  type FilmStage,
  type FilmStyle,
  type FilmSummary,
} from "./types";
import { VOICE_IDS } from "@/lib/voice/voices";
import { ASSET_ID } from "@/lib/brand-types";

const kindOf = (k: string): FilmKind => (k === "image" ? "image" : "film");

/** a film's files: DATA_DIR/films/<id>/ */
export const filmDir = (id: string) => path.join(DATA_DIR, "films", id);

export function parseFilmSettings(raw: unknown): FilmSettings {
  const r = (raw ?? {}) as Partial<Record<keyof FilmSettings, unknown>>;
  const d = DEFAULT_FILM_SETTINGS;
  const voiceEngine = r.voiceEngine === "elevenlabs" ? "elevenlabs" : "local";
  const voices: readonly string[] = voiceEngine === "elevenlabs" ? ELEVENLABS_VOICES : VOICE_IDS;
  const target = Number(r.targetSeconds);
  return {
    targetSeconds: Number.isFinite(target) ? Math.round(Math.min(120, Math.max(10, target))) : d.targetSeconds,
    imageModel: IMAGE_MODEL_IDS.includes(r.imageModel as never) ? (r.imageModel as FilmSettings["imageModel"]) : d.imageModel,
    videoModel: VIDEO_MODEL_IDS.includes(r.videoModel as never) ? (r.videoModel as FilmSettings["videoModel"]) : d.videoModel,
    voiceEngine,
    voice: voices.includes(r.voice as string) ? (r.voice as string) : voiceEngine === "elevenlabs" ? "Sarah" : d.voice,
    captions: typeof r.captions === "boolean" ? r.captions : d.captions,
    clipSound: typeof r.clipSound === "boolean" ? r.clipSound : d.clipSound,
    music: typeof r.music === "string" && (r.music === "auto" || r.music === "none" || ASSET_ID.test(r.music)) ? r.music : d.music,
  };
}

interface FilmRow {
  id: string;
  kind: string;
  title: string;
  brief: string;
  style: string;
  aspect: string;
  settings: unknown;
  plan: unknown;
  chat: unknown;
  stage: string;
  /** timestamps come back as ISO strings (lib/db.ts) */
  created_at: string;
  updated_at: string;
}
interface ItemRow {
  id: string;
  film_id: string;
  kind: FilmItemKind;
  target: string;
  status: FilmItem["status"];
  source: FilmItem["source"];
  model: string | null;
  prompt: string;
  params: unknown;
  task_id: string | null;
  file: string | null;
  mime: string | null;
  seconds: string | null;
  credits: string;
  error: string | null;
  chosen: boolean;
  remote_url: string | null;
  remote_at: string | null;
  created_at: string;
  finished_at: string | null;
  /** made again automatically from this version (it had a problem), with what the new one must show (018) */
  based_on: string | null;
  feedback: string | null;
  check_status: FilmCheck["status"] | null;
  check_issues: FilmCheckIssue[] | null;
  check_fix: string | null;
  check_note: string | null;
  check_ignored: boolean;
}
export type FilmItemRow = ItemRow;

const checkOf = (r: ItemRow): FilmCheck | null =>
  r.check_status
    ? { status: r.check_status, issues: Array.isArray(r.check_issues) ? r.check_issues : [], fix: r.check_fix, note: r.check_note, ignored: r.check_ignored }
    : null;

const toItem = (r: ItemRow): FilmItem => ({
  id: r.id,
  kind: r.kind,
  target: r.target,
  status: r.status,
  source: r.source,
  model: r.model,
  prompt: r.prompt,
  credits: Number(r.credits),
  seconds: r.seconds === null ? null : Number(r.seconds),
  error: r.error,
  chosen: r.chosen,
  mime: r.mime,
  createdAt: r.created_at,
  finishedAt: r.finished_at,
  check: checkOf(r),
  basedOn: r.based_on,
});

/** The user's films, and those made before films had owners. */
export async function listFilms(userId: string): Promise<FilmSummary[]> {
  const rows = await query<FilmRow & { clips: string; credits: string; cover: string | null }>(
    `SELECT f.*,
       (SELECT count(*) FROM film_items i WHERE i.film_id = f.id AND i.kind = (CASE WHEN f.kind = 'image' THEN 'frame' ELSE 'clip' END) AND i.chosen) AS clips,
       (SELECT i.id FROM film_items i WHERE i.film_id = f.id AND i.kind IN ('frame', 'look') AND i.chosen AND i.status = 'done'
          ORDER BY (i.kind = 'frame') DESC, i.created_at LIMIT 1) AS cover,
       (SELECT coalesce(sum(credits), 0) FROM media_usage u WHERE u.film_id = f.id) AS credits
     FROM films f WHERE f.user_id = $1 OR f.user_id IS NULL ORDER BY f.updated_at DESC LIMIT 200`,
    [userId],
  );
  return rows.map((r) => ({
    id: r.id,
    kind: kindOf(r.kind),
    title: r.title,
    style: r.style as FilmStyle,
    aspect: r.aspect as FilmAspect,
    shots: (r.plan as FilmPlan | null)?.shots?.length ?? 0,
    clips: Number(r.clips),
    credits: Number(r.credits),
    cover: r.cover,
    updatedAt: r.updated_at,
  }));
}

export async function filmSpend(filmId: string): Promise<FilmSpend[]> {
  const rows = await query<{ step: FilmSpend["step"]; credits: string; tasks: string }>(
    `SELECT step, sum(credits) AS credits, count(*) AS tasks FROM media_usage WHERE film_id = $1 GROUP BY step`,
    [filmId],
  );
  return rows.map((r) => ({ step: r.step, credits: Number(r.credits), tasks: Number(r.tasks) }));
}

/** the conversation, as stored (anything malformed is dropped) */
function parseChat(raw: unknown): FilmChatMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m): m is FilmChatMessage => !!m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string")
    .map((m) => ({ role: m.role, text: m.text, at: typeof m.at === "string" ? m.at : "", ...(Array.isArray(m.redo) && m.redo.length ? { redo: m.redo } : {}) }));
}

/** the finished MP4's date and size, when there is one */
async function exported(id: string): Promise<Film["exported"]> {
  try {
    const st = await fs.promises.stat(path.join(filmDir(id), "export", "film.mp4"));
    return { at: st.mtime.toISOString(), bytes: st.size };
  } catch {
    return null;
  }
}

export async function getFilm(id: string): Promise<Film | null> {
  const f = await one<FilmRow>(`SELECT * FROM films WHERE id = $1`, [id]);
  if (!f) return null;
  const items = await query<ItemRow>(`SELECT * FROM film_items WHERE film_id = $1 ORDER BY created_at`, [id]);
  return {
    id: f.id,
    kind: kindOf(f.kind),
    title: f.title,
    brief: f.brief,
    style: (FILM_STYLE_IDS.includes(f.style as FilmStyle) ? f.style : FILM_STYLE_IDS[0]) as FilmStyle,
    aspect: (aspectsOf(kindOf(f.kind)).includes(f.aspect as FilmAspect) ? f.aspect : kindOf(f.kind) === "image" ? "1:1" : "16:9") as FilmAspect,
    settings: parseFilmSettings(f.settings),
    plan: f.plan ? normalizePlan(f.plan, kindOf(f.kind)) : null,
    items: items.map(toItem),
    spent: await filmSpend(id),
    stage: (stagesOf(kindOf(f.kind)).includes(f.stage as FilmStage) ? f.stage : "plan") as FilmStage,
    chat: parseChat(f.chat),
    exported: await exported(id),
    ...(kindOf(f.kind) === "film" ? { continuity: await continuityOf(id) } : {}),
    createdAt: f.created_at,
    updatedAt: f.updated_at,
  };
}

// ───────────── the continuity tool's results (lib/film/continuity.ts) ─────────────

interface ContinuityRow {
  id: string;
  film_id: string;
  phase: FilmContinuity["phase"];
  status: FilmContinuity["status"];
  round: number;
  issues: FilmContinuityIssue[] | null;
  note: string | null;
  created_at: string;
  finished_at: string | null;
}

/** a "running" look older than this was cut off (the server restarted): it no longer holds the film back */
export const CONTINUITY_STALE_MS = 20 * 60_000;

/** the latest look at each phase of a film */
export async function continuityOf(filmId: string): Promise<FilmContinuity[]> {
  const rows = await query<ContinuityRow>(
    `SELECT DISTINCT ON (phase) * FROM film_continuity WHERE film_id = $1 ORDER BY phase, created_at DESC`,
    [filmId],
  ).catch(() => [] as ContinuityRow[]);
  return rows.map((r) => ({
    phase: r.phase,
    status: r.status === "running" && Date.now() - Date.parse(r.created_at) > CONTINUITY_STALE_MS ? "skipped" : r.status,
    round: r.round,
    issues: r.issues ?? [],
    note: r.status === "running" && Date.now() - Date.parse(r.created_at) > CONTINUITY_STALE_MS ? "It was cut off (the server restarted)." : r.note,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
  }));
}

/** the phase's look that is open (being made or checked), if any */
export const openContinuity = (filmId: string, phase: FilmContinuity["phase"]) =>
  one<ContinuityRow>(
    `SELECT * FROM film_continuity WHERE film_id = $1 AND phase = $2 AND status = 'running' AND created_at > now() - make_interval(secs => $3) ORDER BY created_at DESC LIMIT 1`,
    [filmId, phase, CONTINUITY_STALE_MS / 1000],
  );

/** open a look at a phase (the phase is starting); an open one is kept */
export async function claimContinuity(filmId: string, phase: FilmContinuity["phase"]): Promise<string> {
  const open = await openContinuity(filmId, phase);
  if (open) return open.id;
  const id = nanoid(12);
  await exec(`INSERT INTO film_continuity (id, film_id, phase, status) VALUES ($1, $2, $3, 'running')`, [id, filmId, phase]);
  return id;
}

/** the flagged shots are being made again: the next look is the second (and last) round */
export const continuityNextRound = (id: string, issues: FilmContinuityIssue[], note: string) =>
  exec(`UPDATE film_continuity SET round = 2, issues = $2, note = $3 WHERE id = $1`, [id, issues.length ? JSON.stringify(issues) : null, note.slice(0, 500)]);

export const finishContinuity = (id: string, status: Exclude<FilmContinuity["status"], "running">, issues: FilmContinuityIssue[], note: string | null) =>
  exec(`UPDATE film_continuity SET status = $2, issues = $3, note = $4, finished_at = now() WHERE id = $1`, [
    id,
    status,
    issues.length ? JSON.stringify(issues) : null,
    note?.slice(0, 500) ?? null,
  ]);

/** a finished look (the final check of the put-together film) */
export async function saveContinuity(filmId: string, phase: FilmContinuity["phase"], status: Exclude<FilmContinuity["status"], "running">, issues: FilmContinuityIssue[], note: string | null) {
  await exec(`INSERT INTO film_continuity (id, film_id, phase, status, issues, note, finished_at) VALUES ($1, $2, $3, $4, $5, $6, now())`, [
    nanoid(12),
    filmId,
    phase,
    status,
    issues.length ? JSON.stringify(issues) : null,
    note?.slice(0, 500) ?? null,
  ]);
}

export async function createFilm(v: { kind?: FilmKind; title: string; brief: string; style: FilmStyle; aspect: FilmAspect; settings?: Partial<FilmSettings>; userId: string }): Promise<Film> {
  const id = nanoid(12);
  await exec(`INSERT INTO films (id, kind, title, brief, style, aspect, settings, user_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [
    id,
    v.kind ?? "film",
    v.title,
    v.brief,
    v.style,
    v.aspect,
    JSON.stringify(parseFilmSettings({ ...DEFAULT_FILM_SETTINGS, ...v.settings })),
    v.userId,
  ]);
  return (await getFilm(id))!;
}

export async function updateFilm(
  id: string,
  patch: {
    title?: string;
    brief?: string;
    style?: FilmStyle;
    aspect?: FilmAspect;
    settings?: Partial<FilmSettings>;
    plan?: FilmPlan | null;
    stage?: FilmStage;
    /** added to the end of the conversation */
    say?: FilmChatMessage[];
  },
): Promise<Film | null> {
  const film = await getFilm(id);
  if (!film) return null;
  // the conversation keeps its last 200 messages
  const chat = patch.say?.length ? [...film.chat, ...patch.say].slice(-200) : film.chat;
  await exec(`UPDATE films SET title = $2, brief = $3, style = $4, aspect = $5, settings = $6, plan = $7, stage = $8, chat = $9, updated_at = now() WHERE id = $1`, [
    id,
    patch.title ?? film.title,
    patch.brief ?? film.brief,
    patch.style ?? film.style,
    patch.aspect ?? film.aspect,
    JSON.stringify(parseFilmSettings({ ...film.settings, ...patch.settings })),
    patch.plan === undefined ? (film.plan ? JSON.stringify(film.plan) : null) : patch.plan ? JSON.stringify(normalizePlan(patch.plan, film.kind)) : null,
    patch.stage ?? film.stage,
    JSON.stringify(chat),
  ]);
  return getFilm(id);
}

/**
 * Who starred in the team's latest videos ("Maya (person): woman in her early 30s, …"): the director casts someone
 * different, so the team's videos don't all show the same person.
 */
export async function recentCast(exceptFilm: string, limit = 6): Promise<string[]> {
  const rows = await query<{ plan: unknown }>(`SELECT plan FROM films WHERE kind = 'film' AND plan IS NOT NULL AND id <> $1 ORDER BY created_at DESC LIMIT 8`, [exceptFilm]).catch(() => []);
  const out: string[] = [];
  for (const r of rows) {
    const plan = normalizePlan(typeof r.plan === "string" ? JSON.parse(r.plan) : r.plan);
    for (const c of plan.characters) if ((c.kind === "person" || c.kind === "character") && out.length < limit) out.push(`${c.name} (${c.kind}): ${c.look.slice(0, 120)}`);
  }
  return out;
}

export const touchFilm = (id: string) => exec(`UPDATE films SET updated_at = now() WHERE id = $1`, [id]);

export async function deleteFilm(id: string): Promise<boolean> {
  const n = await exec(`DELETE FROM films WHERE id = $1`, [id]);
  await fs.promises.rm(filmDir(id), { recursive: true, force: true });
  return n > 0;
}

// ───────────── items ─────────────

export async function insertItem(v: {
  filmId: string;
  kind: FilmItemKind;
  target: string;
  status: FilmItem["status"];
  source: FilmItem["source"];
  model?: string | null;
  prompt?: string;
  params?: unknown;
  credits?: number;
  file?: string | null;
  mime?: string | null;
  seconds?: number | null;
  /** made again automatically from this version, with what the new one must show */
  basedOn?: string | null;
  feedback?: string | null;
}): Promise<ItemRow> {
  const id = nanoid(12);
  const done = v.status !== "running";
  const row = await one<ItemRow>(
    `INSERT INTO film_items (id, film_id, kind, target, status, source, model, prompt, params, credits, file, mime, seconds, based_on, feedback, finished_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, ${done ? "now()" : "NULL"}) RETURNING *`,
    [
      id,
      v.filmId,
      v.kind,
      v.target,
      v.status,
      v.source,
      v.model ?? null,
      v.prompt ?? "",
      v.params ? JSON.stringify(v.params) : null,
      v.credits ?? 0,
      v.file ?? null,
      v.mime ?? null,
      v.seconds ?? null,
      v.basedOn ?? null,
      v.feedback ?? null,
    ],
  );
  await touchFilm(v.filmId);
  return row!;
}

export async function updateItem(
  id: string,
  patch: Partial<{ status: FilmItem["status"]; task_id: string; file: string; mime: string; seconds: number; credits: number; error: string | null; remote_url: string; remote_at: Date }>,
) {
  const keys = Object.keys(patch) as (keyof typeof patch)[];
  if (!keys.length) return;
  const sets = keys.map((k, i) => `${k} = $${i + 2}`);
  if (patch.status && patch.status !== "running") sets.push("finished_at = now()");
  await exec(`UPDATE film_items SET ${sets.join(", ")} WHERE id = $1`, [id, ...keys.map((k) => patch[k])]);
}

export const getItem = (filmId: string, itemId: string) => one<ItemRow>(`SELECT * FROM film_items WHERE film_id = $1 AND id = $2`, [filmId, itemId]);
export const runningItems = () => query<ItemRow>(`SELECT * FROM film_items WHERE status = 'running' ORDER BY created_at`);

/** the version used for the next step (only finished ones can be chosen) */
export const chosenItem = (filmId: string, kind: FilmItemKind, target: string) =>
  one<ItemRow>(`SELECT * FROM film_items WHERE film_id = $1 AND kind = $2 AND target = $3 AND chosen AND status = 'done'`, [filmId, kind, target]);

/** make `itemId` the chosen version of its target */
export async function chooseItem(filmId: string, itemId: string): Promise<boolean> {
  return tx(async (db) => {
    const item = await one<ItemRow>(`SELECT * FROM film_items WHERE film_id = $1 AND id = $2 AND status = 'done' FOR UPDATE`, [filmId, itemId], db);
    if (!item) return false;
    await exec(`UPDATE film_items SET chosen = false WHERE film_id = $1 AND kind = $2 AND target = $3 AND chosen`, [filmId, item.kind, item.target], db);
    await exec(`UPDATE film_items SET chosen = true WHERE id = $1`, [itemId], db);
    await exec(`UPDATE films SET updated_at = now() WHERE id = $1`, [filmId], db);
    return true;
  });
}

// ───────────── the checker's verdicts ─────────────

/** save (part of) the checker's verdict on an item; a new verdict clears an earlier "ignore" */
export async function saveCheck(itemId: string, v: { status: FilmCheck["status"]; issues?: FilmCheckIssue[]; fix?: string | null; note?: string | null }) {
  await exec(`UPDATE film_items SET check_status = $2, check_issues = $3, check_fix = $4, check_note = $5, check_ignored = false WHERE id = $1`, [
    itemId,
    v.status,
    v.issues?.length ? JSON.stringify(v.issues) : null,
    v.fix ?? null,
    v.note ?? null,
  ]);
}

/** why a failed version wasn't made again automatically (shown with its problems) */
export const noteCheck = (itemId: string, note: string) => exec(`UPDATE film_items SET check_note = $2 WHERE id = $1`, [itemId, note.slice(0, 300)]);

/** the person decided the checker's warning is wrong: it's no longer shown as a problem */
export async function ignoreCheck(filmId: string, itemId: string): Promise<boolean> {
  return (await exec(`UPDATE film_items SET check_ignored = true WHERE film_id = $1 AND id = $2 AND check_status = 'failed'`, [filmId, itemId])) > 0;
}

/** finished versions whose check was cut off (the server restarted while it ran) */
export const checksRunning = (filmId: string) => query<ItemRow>(`SELECT * FROM film_items WHERE film_id = $1 AND status = 'done' AND check_status = 'running'`, [filmId]);

/** a newer version of the same shot's picture / video (made or being made) */
export const hasNewerVersion = async (row: Pick<ItemRow, "film_id" | "kind" | "target" | "created_at">) =>
  !!(await one(`SELECT 1 FROM film_items WHERE film_id = $1 AND kind = $2 AND target = $3 AND created_at > $4 LIMIT 1`, [row.film_id, row.kind, row.target, row.created_at]));

/** who started an item (pays for it: their credit limits apply), from its cost record */
export const payerOf = async (itemId: string) =>
  (await one<{ user_id: string | null }>(`SELECT user_id FROM media_usage WHERE item_id = $1 ORDER BY created_at LIMIT 1`, [itemId]))?.user_id ?? null;

export async function deleteItem(filmId: string, itemId: string): Promise<boolean> {
  const row = await one<ItemRow>(`DELETE FROM film_items WHERE film_id = $1 AND id = $2 AND status <> 'running' RETURNING *`, [filmId, itemId]);
  if (row?.file) await fs.promises.rm(row.file, { force: true });
  return !!row;
}

// ───────────── spending (kie.ai credits) ─────────────
// One record for everything kie.ai costs (media_usage, also read by the admin console): a row per task, made when the
// task starts with its estimate (status running), and given what kie.ai says it cost when it ends.

const usageKind = (step: FilmSpend["step"]) => (step === "clip" ? "video" : step === "voice" ? "audio" : "image");

/** which feature a step's cost counts under in the admin console: characters' and products' pictures, AI pictures, AI videos */
export const usageFeature = (film: { kind: FilmKind }, step: FilmSpend["step"]): MediaFeature =>
  step === "look" ? "characters" : film.kind === "image" ? "pictures" : "videos";

type UsageRow = { filmId: string | null; itemId: string | null; step: FilmSpend["step"]; feature: MediaFeature; model: string; userId: string | null };

/** a task started: recorded at its estimate until it ends */
export async function addUsage(v: UsageRow & { taskId: string; credits: number }) {
  await exec(
    `INSERT INTO media_usage (kind, provider, model, task_id, status, credits, film_id, item_id, step, feature, user_id)
     VALUES ($1, 'kie', $2, $3, 'running', $4, $5, $6, $7, $8, $9)`,
    [usageKind(v.step), v.model, v.taskId, v.credits, v.filmId, v.itemId, v.step, v.feature, v.userId],
  );
}

/** kie.ai turned a request down before starting a task (nothing charged): recorded so the console sees refusals */
export async function addRefused(v: UsageRow & { error: string }) {
  await exec(
    `INSERT INTO media_usage (kind, provider, model, task_id, status, credits, film_id, item_id, step, feature, user_id, error)
     VALUES ($1, 'kie', $2, NULL, 'failed', 0, $3, $4, $5, $6, $7, $8)`,
    [usageKind(v.step), v.model, v.filmId, v.itemId, v.step, v.feature, v.userId, v.error.slice(0, 500)],
  );
}

/** the task ended: record what kie.ai says it cost (0 when it failed) */
export const finalUsage = (taskId: string, credits: number, ok: boolean, error?: string) =>
  exec(
    `UPDATE media_usage SET credits = $2, status = $3, error = $4, elapsed_ms = (extract(epoch FROM now() - created_at) * 1000)::int
      WHERE task_id = $1 AND film_id IS NOT NULL AND status = 'running'`,
    [taskId, credits, ok ? "success" : "failed", error?.slice(0, 500) ?? null],
  );

export interface TeamSpend {
  /** every kie.ai task the app started (AI pictures and videos, slides, characters) */
  total: number;
  last7days: number;
  byStep: FilmSpend[];
  /** tasks still running (their cost is an estimate) */
  pending: number;
}
export async function teamSpend(): Promise<TeamSpend> {
  const t = await one<{ total: string; week: string; pending: string }>(
    `SELECT coalesce(sum(credits), 0) AS total,
            coalesce(sum(credits) FILTER (WHERE created_at > now() - interval '7 days'), 0) AS week,
            count(*) FILTER (WHERE status = 'running') AS pending
     FROM media_usage WHERE provider = 'kie'`,
  );
  const steps = await query<{ step: FilmSpend["step"]; credits: string; tasks: string }>(
    `SELECT coalesce(step, kind) AS step, sum(credits) AS credits, count(*) AS tasks FROM media_usage WHERE provider = 'kie' GROUP BY 1`,
  );
  return {
    total: Number(t?.total ?? 0),
    last7days: Number(t?.week ?? 0),
    pending: Number(t?.pending ?? 0),
    byStep: steps.map((r) => ({ step: r.step, credits: Number(r.credits), tasks: Number(r.tasks) })),
  };
}
