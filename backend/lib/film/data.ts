import "server-only";
import fs from "node:fs";
import path from "node:path";
import { nanoid } from "nanoid";
import { DATA_DIR, exec, one, query, tx } from "@/lib/db";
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
}
export type FilmItemRow = ItemRow;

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
});

/** The user's films, and those made before films had owners. */
export async function listFilms(userId: string): Promise<FilmSummary[]> {
  const rows = await query<FilmRow & { clips: string; credits: string; cover: string | null }>(
    `SELECT f.*,
       (SELECT count(*) FROM film_items i WHERE i.film_id = f.id AND i.kind = (CASE WHEN f.kind = 'image' THEN 'frame' ELSE 'clip' END) AND i.chosen) AS clips,
       (SELECT i.id FROM film_items i WHERE i.film_id = f.id AND i.kind IN ('frame', 'look') AND i.chosen AND i.status = 'done'
          ORDER BY (i.kind = 'frame') DESC, i.created_at LIMIT 1) AS cover,
       (SELECT coalesce(sum(credits), 0) FROM kie_usage u WHERE u.film_id = f.id) AS credits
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
    `SELECT step, sum(credits) AS credits, count(*) AS tasks FROM kie_usage WHERE film_id = $1 GROUP BY step`,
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
    createdAt: f.created_at,
    updatedAt: f.updated_at,
  };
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
}): Promise<ItemRow> {
  const id = nanoid(12);
  const done = v.status !== "running";
  const row = await one<ItemRow>(
    `INSERT INTO film_items (id, film_id, kind, target, status, source, model, prompt, params, credits, file, mime, seconds, finished_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, ${done ? "now()" : "NULL"}) RETURNING *`,
    [id, v.filmId, v.kind, v.target, v.status, v.source, v.model ?? null, v.prompt ?? "", v.params ? JSON.stringify(v.params) : null, v.credits ?? 0, v.file ?? null, v.mime ?? null, v.seconds ?? null],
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

export async function deleteItem(filmId: string, itemId: string): Promise<boolean> {
  const row = await one<ItemRow>(`DELETE FROM film_items WHERE film_id = $1 AND id = $2 AND status <> 'running' RETURNING *`, [filmId, itemId]);
  if (row?.file) await fs.promises.rm(row.file, { force: true });
  return !!row;
}

// ───────────── spending (kie.ai credits) ─────────────

export async function addUsage(v: { filmId: string | null; itemId: string | null; step: FilmSpend["step"]; model: string; taskId: string; credits: number }) {
  await exec(`INSERT INTO kie_usage (film_id, item_id, step, model, task_id, credits) VALUES ($1, $2, $3, $4, $5, $6)`, [v.filmId, v.itemId, v.step, v.model, v.taskId, v.credits]);
}

/** the task ended: record what kie.ai says it cost (0 when it failed) */
export const finalUsage = (taskId: string, credits: number) => exec(`UPDATE kie_usage SET credits = $2, final = true WHERE task_id = $1`, [taskId, credits]);

export interface TeamSpend {
  /** every task the app started, all films */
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
            count(*) FILTER (WHERE NOT final) AS pending
     FROM kie_usage`,
  );
  const steps = await query<{ step: FilmSpend["step"]; credits: string; tasks: string }>(`SELECT step, sum(credits) AS credits, count(*) AS tasks FROM kie_usage GROUP BY step`);
  return {
    total: Number(t?.total ?? 0),
    last7days: Number(t?.week ?? 0),
    pending: Number(t?.pending ?? 0),
    byStep: steps.map((r) => ({ step: r.step, credits: Number(r.credits), tasks: Number(r.tasks) })),
  };
}
