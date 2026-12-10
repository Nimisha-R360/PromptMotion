import "server-only";
import { nanoid } from "nanoid";
import { exec, one, query, tx, type Db } from "@/lib/db";
import { listMedia } from "@/lib/assets";
import type { SlideSpec } from "@/runtime/types";
import { OUTPUT_MODES, type Message, type Mood, type OutputMode, type Project, type ProjectMode, type ProjectStage, type ProjectSummary, type BinItem, type Slide, type SlideBrief, type SlideStatus } from "@/lib/types";
import { parseStartOptions, type StartOptions } from "@/lib/start-options";
import { DEFAULT_MEDIA_MODELS, type MediaModels } from "@/lib/media-models";
import { parseVoiceSettings, type VoiceSettings } from "@/lib/voice/voices";

interface ProjectRow {
  id: string;
  title: string;
  mode: ProjectMode;
  prompt: string;
  theme: string;
  mood: Mood;
  stage: ProjectStage;
  current_index: number;
  source_name: string | null;
  options: unknown;
  voice: unknown;
  created_at: string;
  updated_at: string;
}
interface SlideRow {
  id: number;
  idx: number;
  status: SlideStatus;
  brief: SlideBrief;
  spec: SlideSpec | null;
  revision: number;
  history: unknown[];
  updated_at: string;
}
interface MessageRow {
  id: number;
  role: Message["role"];
  kind: Message["kind"];
  content: string;
  meta: Record<string, unknown> | null;
  created_at: string;
}

/** JSONB parameters are sent as JSON text (`undefined` values are dropped, as before). */
const json = (v: unknown) => JSON.stringify(v ?? null);
const touch = (projectId: string, db?: Db) => exec(`UPDATE projects SET updated_at = now() WHERE id = $1`, [projectId], db);

function mapSlide(r: SlideRow): Slide {
  return { id: r.id, index: r.idx, status: r.status, brief: r.brief, spec: r.spec, revision: r.revision, updatedAt: r.updated_at };
}
function mapMessage(r: MessageRow): Message {
  return { id: r.id, role: r.role, kind: r.kind, content: r.content, meta: r.meta, createdAt: r.created_at };
}

export async function createProject(input: {
  title: string;
  mode: ProjectMode;
  prompt?: string;
  theme?: string;
  mood?: Mood;
  stage?: ProjectStage;
  sourceName?: string;
  options?: StartOptions;
  /** the signed-in user creating it (their usage on it is counted for them) */
  userId?: string | null;
}): Promise<string> {
  const id = nanoid(12);
  await exec(
    `INSERT INTO projects (id, title, mode, prompt, theme, mood, stage, source_name, options, user_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      id,
      input.title.slice(0, 120),
      input.mode,
      input.prompt ?? "",
      input.theme ?? "midnight",
      input.mood ?? "energetic",
      input.stage ?? "outline",
      input.sourceName ?? null,
      json(input.options ?? {}),
      input.userId ?? null,
    ],
  );
  return id;
}

/** The output mode is kept in the options column next to the start options, but read on its own. */
function readOutput(v: unknown): OutputMode {
  const o = v && typeof v === "object" ? (v as { output?: unknown }).output : undefined;
  return OUTPUT_MODES.includes(o as OutputMode) ? (o as OutputMode) : "slides";
}

function readMediaModels(v: unknown): MediaModels {
  const o = v && typeof v === "object" ? (v as { imageModel?: unknown; videoModel?: unknown }) : {};
  // ids are checked against the admin console's catalog when they are saved
  const ok = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 120;
  return {
    image: ok(o.imageModel) ? o.imageModel : DEFAULT_MEDIA_MODELS.image,
    video: ok(o.videoModel) ? o.videoModel : DEFAULT_MEDIA_MODELS.video,
  };
}

/** Choose the image / video model for generated slides (kept with the project's options). */
export async function setMediaModels(id: string, models: Partial<MediaModels>) {
  const patch: Record<string, string> = {};
  if (models.image) patch.imageModel = models.image;
  if (models.video) patch.videoModel = models.video;
  if (!Object.keys(patch).length) return;
  await exec(`UPDATE projects SET options = options || $2::jsonb, updated_at = now() WHERE id = $1`, [id, json(patch)]);
}

/** Choose what each slide is made of: animated slides only, or a generated image / video clip per slide. */
export async function setOutputMode(id: string, output: OutputMode) {
  await exec(`UPDATE projects SET options = options || jsonb_build_object('output', $2::text), updated_at = now() WHERE id = $1`, [id, output]);
}

function readOptions(v: unknown): StartOptions {
  try {
    return parseStartOptions(v ?? {});
  } catch {
    return {};
  }
}

function readVoice(v: unknown): VoiceSettings {
  try {
    return parseVoiceSettings(v ?? {});
  } catch {
    return parseVoiceSettings({});
  }
}

/** Save the voiceover settings (merged with the current ones). */
export async function setVoiceover(id: string, patch: Partial<VoiceSettings>): Promise<VoiceSettings> {
  const p = await one<{ voice: unknown }>(`SELECT voice FROM projects WHERE id = $1`, [id]);
  const next = parseVoiceSettings({ ...readVoice(p?.voice), ...patch });
  await exec(`UPDATE projects SET voice = $1, updated_at = now() WHERE id = $2`, [json(next), id]);
  return next;
}

export async function getProject(id: string): Promise<Project | null> {
  // a project in the Bin is gone for everything but the Bin itself
  const p = await one<ProjectRow>(`SELECT * FROM projects WHERE id = $1 AND deleted_at IS NULL`, [id]);
  if (!p) return null;
  const [slides, messages, media] = await Promise.all([
    query<SlideRow>(`SELECT * FROM slides WHERE project_id = $1 ORDER BY idx`, [id]),
    query<MessageRow>(`SELECT * FROM messages WHERE project_id = $1 ORDER BY id`, [id]),
    listMedia(id),
  ]);
  return {
    id: p.id,
    title: p.title,
    mode: p.mode,
    prompt: p.prompt,
    theme: p.theme,
    mood: p.mood,
    stage: p.stage,
    currentIndex: p.current_index,
    sourceName: p.source_name,
    options: readOptions(p.options),
    output: readOutput(p.options),
    mediaModels: readMediaModels(p.options),
    voiceover: readVoice(p.voice),
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    slides: slides.map(mapSlide),
    messages: messages.map(mapMessage),
    media,
  };
}

/** A user's projects (`owner` = their id), or those no account owns yet (`owner` = null: made before accounts, claimable). */
export async function listProjects(owner: string | null, limit = 50): Promise<ProjectSummary[]> {
  const rows = await query<ProjectRow & { slide_count: number; approved_count: number }>(
    `SELECT p.id, p.title, p.mode, p.stage, p.theme, p.updated_at,
            COUNT(s.id) AS slide_count,
            COUNT(s.id) FILTER (WHERE s.status = 'approved') AS approved_count
     FROM projects p LEFT JOIN slides s ON s.project_id = p.id
     WHERE p.deleted_at IS NULL AND p.user_id IS NOT DISTINCT FROM $2
     GROUP BY p.id ORDER BY p.updated_at DESC LIMIT $1`,
    [limit, owner],
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    mode: r.mode,
    stage: r.stage,
    theme: r.theme,
    slideCount: r.slide_count,
    approvedCount: r.approved_count,
    updatedAt: r.updated_at,
  }));
}

export async function deleteProject(id: string): Promise<boolean> {
  return (await exec(`DELETE FROM projects WHERE id = $1`, [id])) > 0;
}

// ───────────────────────── Bin ─────────────────────────

/** how long a deleted video stays in the Bin before it is removed for good */
export const BIN_DAYS = 30;

/** Delete a video: it moves to the Bin (restorable for BIN_DAYS days). */
export async function moveProjectToBin(id: string): Promise<boolean> {
  return (await exec(`UPDATE projects SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL`, [id])) > 0;
}

/** Take a video out of the Bin, as it was. */
export async function restoreProjectFromBin(id: string): Promise<boolean> {
  return (await exec(`UPDATE projects SET deleted_at = NULL WHERE id = $1 AND deleted_at IS NOT NULL`, [id])) > 0;
}

/** Remove a video in the Bin for good (slides, chat, jobs and memory go with it: ON DELETE CASCADE). */
export async function deleteProjectFromBin(id: string): Promise<boolean> {
  return (await exec(`DELETE FROM projects WHERE id = $1 AND deleted_at IS NOT NULL`, [id])) > 0;
}

/** Remove every video that has been in the Bin for BIN_DAYS days; returns their ids (their files go next). */
export async function purgeExpiredBin(): Promise<string[]> {
  const rows = await query<{ id: string }>(`DELETE FROM projects WHERE deleted_at IS NOT NULL AND deleted_at < now() - make_interval(days => $1) RETURNING id`, [BIN_DAYS]);
  return rows.map((r) => r.id);
}

/** The videos in the Bin, most recently deleted first. */
/** The user's deleted videos (restorable until purge_at). */
export async function listBin(userId: string, limit = 200): Promise<BinItem[]> {
  const rows = await query<ProjectRow & { slide_count: number; approved_count: number; deleted_at: string; purge_at: string }>(
    `SELECT p.id, p.title, p.mode, p.stage, p.theme, p.updated_at, p.deleted_at,
            p.deleted_at + make_interval(days => $2) AS purge_at,
            COUNT(s.id) AS slide_count,
            COUNT(s.id) FILTER (WHERE s.status = 'approved') AS approved_count
     FROM projects p LEFT JOIN slides s ON s.project_id = p.id
     WHERE p.deleted_at IS NOT NULL AND p.user_id = $3
     GROUP BY p.id ORDER BY p.deleted_at DESC LIMIT $1`,
    [limit, BIN_DAYS, userId],
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    mode: r.mode,
    stage: r.stage,
    theme: r.theme,
    slideCount: r.slide_count,
    approvedCount: r.approved_count,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at,
    purgeAt: r.purge_at,
  }));
}

const PROJECT_COLS = { title: "title", theme: "theme", mood: "mood", stage: "stage", currentIndex: "current_index", prompt: "prompt" } as const;
export async function updateProject(id: string, patch: Partial<Pick<Project, keyof typeof PROJECT_COLS>>) {
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const [k, col] of Object.entries(PROJECT_COLS)) {
    const v = patch[k as keyof typeof patch];
    if (v !== undefined) {
      vals.push(v);
      sets.push(`${col} = $${vals.length}`);
    }
  }
  if (!sets.length) return;
  vals.push(id);
  await exec(`UPDATE projects SET ${sets.join(", ")}, updated_at = now() WHERE id = $${vals.length}`, vals);
}

/** Replace all slide briefs (outline accepted/revised or upload parsed). */
export async function replaceSlides(projectId: string, briefs: SlideBrief[]) {
  await tx(async (db) => {
    await exec(`DELETE FROM slides WHERE project_id = $1`, [projectId], db);
    if (briefs.length)
      await exec(
        `INSERT INTO slides (project_id, idx, brief) SELECT $1, i - 1, b FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS t(b, i)`,
        [projectId, json(briefs)],
        db,
      );
    await touch(projectId, db);
  });
}

/** Insert a new in-review slide right after `afterIndex` (-1: first), shifting later slides down. `spec` null: not designed yet. */
export async function insertSlideAfter(projectId: string, afterIndex: number, brief: SlideBrief, spec: SlideSpec | null) {
  await tx(async (db) => {
    // two-step shift keeps UNIQUE(project_id, idx) satisfied
    await exec(`UPDATE slides SET idx = -(idx + 1) WHERE project_id = $1 AND idx > $2`, [projectId, afterIndex], db);
    await exec(`UPDATE slides SET idx = -idx WHERE project_id = $1 AND idx < 0`, [projectId], db);
    await exec(`INSERT INTO slides (project_id, idx, brief, spec, status, revision) VALUES ($1, $2, $3, $4, 'review', 1)`, [projectId, afterIndex + 1, json(brief), spec ? json(spec) : null], db);
    await touch(projectId, db);
  });
}

/** Remove one slide and close the gap (later slides move up by one). */
export async function deleteSlideAt(projectId: string, index: number) {
  await tx(async (db) => {
    const n = await exec(`DELETE FROM slides WHERE project_id = $1 AND idx = $2`, [projectId, index], db);
    if (!n) throw new Error("slide not found");
    // two-step shift keeps UNIQUE(project_id, idx) satisfied
    await exec(`UPDATE slides SET idx = -(idx - 1) - 1 WHERE project_id = $1 AND idx > $2`, [projectId, index], db);
    await exec(`UPDATE slides SET idx = -(idx + 1) WHERE project_id = $1 AND idx < 0`, [projectId], db);
    await touch(projectId, db);
  });
}

/** Move the slide at `from` so it ends up at position `to` (0-based); the slides in between shift by one. */
export async function moveSlideTo(projectId: string, from: number, to: number) {
  if (from === to) return;
  await tx(async (db) => {
    // park the moving slide, shift the range between, then drop it into place (UNIQUE(project_id, idx) holds throughout)
    const PARK = -1_000_000;
    const n = await exec(`UPDATE slides SET idx = $3 WHERE project_id = $1 AND idx = $2`, [projectId, from, PARK], db);
    if (!n) throw new Error("slide not found");
    const [lo, hi, step] = from < to ? [from + 1, to, -1] : [to, from - 1, 1];
    await exec(`UPDATE slides SET idx = -(idx + $4) - 1 WHERE project_id = $1 AND idx BETWEEN $2 AND $3`, [projectId, lo, hi, step], db);
    await exec(`UPDATE slides SET idx = -(idx + 1) WHERE project_id = $1 AND idx < 0 AND idx <> $2`, [projectId, PARK], db);
    await exec(`UPDATE slides SET idx = $3 WHERE project_id = $1 AND idx = $2`, [projectId, PARK, to], db);
    await touch(projectId, db);
  });
}

/** Everything needed to put a removed slide back exactly as it was (timeline undo). */
export interface SlideSnapshot {
  brief: SlideBrief;
  spec: SlideSpec | null;
  status: SlideStatus;
  revision: number;
  history: unknown[];
}

export async function snapshotSlide(projectId: string, index: number): Promise<SlideSnapshot | null> {
  const r = await one<SlideRow>(`SELECT * FROM slides WHERE project_id = $1 AND idx = $2`, [projectId, index]);
  return r ? { brief: r.brief, spec: r.spec, status: r.status, revision: r.revision, history: r.history ?? [] } : null;
}

/** Put a removed slide back at position `index` (later slides move down by one), with its design, status and history. */
export async function restoreSlideAt(projectId: string, index: number, s: SlideSnapshot) {
  await tx(async (db) => {
    // two-step shift keeps UNIQUE(project_id, idx) satisfied
    await exec(`UPDATE slides SET idx = -(idx + 1) - 1 WHERE project_id = $1 AND idx >= $2`, [projectId, index], db);
    await exec(`UPDATE slides SET idx = -idx - 1 WHERE project_id = $1 AND idx < 0`, [projectId], db);
    await exec(`INSERT INTO slides (project_id, idx, brief, spec, status, revision, history) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [projectId, index, json(s.brief), json(s.spec), s.status, s.revision, json(s.history)], db);
    await touch(projectId, db);
  });
}

/** Persist content edits the user asked for (e.g. "add text … to the slide") so later redesigns keep them. */
export async function updateSlideBrief(projectId: string, index: number, brief: SlideBrief) {
  await exec(`UPDATE slides SET brief = $1, updated_at = now() WHERE project_id = $2 AND idx = $3`, [json(brief), projectId, index]);
}

export async function getSlide(projectId: string, index: number): Promise<Slide | null> {
  const r = await one<SlideRow>(`SELECT * FROM slides WHERE project_id = $1 AND idx = $2`, [projectId, index]);
  return r ? mapSlide(r) : null;
}

/** Store a new design for a slide (keeps the previous one in history with the feedback that replaced it). */
export async function saveSlideSpec(projectId: string, index: number, spec: SlideSpec, feedback?: string) {
  // the history append happens in SQL, so a concurrent edit can't drop an entry
  const n = await exec(
    `UPDATE slides SET
       history = CASE WHEN spec IS NULL THEN history ELSE (
         SELECT COALESCE(jsonb_agg(e ORDER BY o), '[]'::jsonb) FROM (
           SELECT e, o FROM jsonb_array_elements(history || jsonb_build_array(jsonb_build_object('spec', spec, 'feedback', $1::text, 'at', now()))) WITH ORDINALITY AS h(e, o)
           ORDER BY o DESC LIMIT 10
         ) last) END,
       spec = $2, status = 'review', revision = revision + 1, updated_at = now()
     WHERE project_id = $3 AND idx = $4`,
    [feedback ?? null, json(spec), projectId, index],
  );
  if (!n) throw new Error("slide not found");
  await touch(projectId);
}

/** Direct edit (e.g. applying a library component) — does not create a new revision. */
export async function patchSlideSpec(projectId: string, index: number, spec: SlideSpec) {
  await exec(`UPDATE slides SET spec = $1, updated_at = now() WHERE project_id = $2 AND idx = $3`, [json(spec), projectId, index]);
  await touch(projectId);
}

export async function setSlideStatus(projectId: string, index: number, status: SlideStatus) {
  await exec(`UPDATE slides SET status = $1, updated_at = now() WHERE project_id = $2 AND idx = $3`, [status, projectId, index]);
  await touch(projectId);
}

export async function addMessage(projectId: string, role: Message["role"], kind: Message["kind"], content: string, meta?: Record<string, unknown>): Promise<number> {
  const row = await one<{ id: number }>(`INSERT INTO messages (project_id, role, kind, content, meta) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [
    projectId,
    role,
    kind,
    content,
    meta ? json(meta) : null,
  ]);
  await touch(projectId);
  return row!.id;
}
