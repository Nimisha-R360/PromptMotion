import "server-only";
import { nanoid } from "nanoid";
import { exec, one, query, tx } from "@/lib/db";
import { sceneFrom } from "./ops";
import { EMPTY_SCENE, type Design, type DesignMessage, type DesignSummary, type DesignVersion, type Scene } from "./scene-types";

/** 3D Studio · a user's designs, their saved scene versions and their chat (tables from migration 024_studio3d). */

export const MAX_TITLE = 80;
export const MAX_DESIGNS = 200;
export const MAX_MESSAGE = 2000;

export class DesignError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface Row {
  id: string;
  title: string;
  scene: unknown;
  version: number;
  rev: number;
  created_at: string;
  updated_at: string;
}
const COLUMNS = "id, title, scene, version, rev, created_at, updated_at";
const toDesign = (r: Row): Design => ({
  id: r.id,
  title: r.title,
  scene: sceneFrom(r.scene, EMPTY_SCENE),
  version: r.version,
  rev: r.rev,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const cleanTitle = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);

export async function listDesigns(userId: string): Promise<DesignSummary[]> {
  const rows = await query<{ id: string; title: string; objects: number; updated_at: string }>(
    `SELECT id, title, jsonb_array_length(scene->'objects') AS objects, updated_at
       FROM studio3d_designs WHERE user_id = $1 ORDER BY updated_at DESC LIMIT $2`,
    [userId, MAX_DESIGNS],
  );
  return rows.map((r) => ({ id: r.id, title: r.title, objects: r.objects, updatedAt: r.updated_at }));
}

export async function createDesign(userId: string, title: string): Promise<Design> {
  const name = cleanTitle(title) || "Untitled design";
  const count = await one<{ n: number }>(`SELECT count(*)::int AS n FROM studio3d_designs WHERE user_id = $1`, [userId]);
  if ((count?.n ?? 0) >= MAX_DESIGNS) throw new DesignError(409, "too_many", `You can keep up to ${MAX_DESIGNS} designs. Delete one first.`);
  const id = nanoid(12);
  const scene = JSON.stringify(EMPTY_SCENE);
  return tx(async (db) => {
    const row = await one<Row>(
      `INSERT INTO studio3d_designs (id, user_id, title, scene) VALUES ($1, $2, $3, $4::jsonb) RETURNING ${COLUMNS}`,
      [id, userId, name, scene],
      db,
    );
    await exec(`INSERT INTO studio3d_versions (design_id, version, scene, note) VALUES ($1, 1, $2::jsonb, 'empty scene')`, [id, scene], db);
    return toDesign(row!);
  });
}

export async function getDesign(userId: string, id: string): Promise<Design | null> {
  const row = await one<Row>(`SELECT ${COLUMNS} FROM studio3d_designs WHERE id = $1 AND user_id = $2`, [id, userId]);
  return row ? toDesign(row) : null;
}

export async function renameDesign(userId: string, id: string, title: string): Promise<Design | null> {
  const name = cleanTitle(title);
  if (!name) throw new DesignError(400, "invalid_title", "Give the design a name.");
  const row = await one<Row>(
    `UPDATE studio3d_designs SET title = $3, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING ${COLUMNS}`,
    [id, userId, name],
  );
  return row ? toDesign(row) : null;
}

export async function deleteDesign(userId: string, id: string): Promise<boolean> {
  return (await exec(`DELETE FROM studio3d_designs WHERE id = $1 AND user_id = $2`, [id, userId])) > 0;
}

const STALE = "This design was changed somewhere else (another tab?). Reload it to get the newest version.";
/** nothing was updated: the design is gone, or it was saved since `rev` */
async function notSaved(userId: string, id: string): Promise<DesignError> {
  return (await getDesign(userId, id)) ? new DesignError(409, "stale", STALE) : new DesignError(404, "not_found", "Design not found");
}

/** Save an edit made in the editor (no new version). `rev`: the save it was made from; a newer one refuses it. */
export async function autosave(userId: string, id: string, scene: Scene, rev: number): Promise<{ rev: number }> {
  const row = await one<{ rev: number }>(
    `UPDATE studio3d_designs SET scene = $3::jsonb, rev = rev + 1, updated_at = now() WHERE id = $1 AND user_id = $2 AND rev = $4 RETURNING rev`,
    [id, userId, JSON.stringify(scene), rev],
  );
  if (!row) throw await notSaved(userId, id);
  return row;
}

/** Save a new scene as the design's next version. `rev`: as in autosave. */
export async function saveScene(userId: string, id: string, scene: Scene, note: string, rev: number): Promise<Design> {
  const saved = await tx(async (db) => {
    const json = JSON.stringify(scene);
    const row = await one<Row>(
      `UPDATE studio3d_designs SET scene = $3::jsonb, version = version + 1, rev = rev + 1, updated_at = now()
        WHERE id = $1 AND user_id = $2 AND rev = $4 RETURNING ${COLUMNS}`,
      [id, userId, json, rev],
      db,
    );
    if (row) await exec(`INSERT INTO studio3d_versions (design_id, version, scene, note) VALUES ($1, $2, $3::jsonb, $4)`, [id, row.version, json, note.slice(0, 200)], db);
    return row;
  });
  if (!saved) throw await notSaved(userId, id);
  return toDesign(saved);
}

/** The design's saved versions, newest first. */
export async function listVersions(designId: string): Promise<DesignVersion[]> {
  const rows = await query<{ version: number; note: string; objects: number; created_at: string }>(
    `SELECT version, note, jsonb_array_length(scene->'objects') AS objects, created_at FROM studio3d_versions WHERE design_id = $1 ORDER BY version DESC LIMIT 200`,
    [designId],
  );
  return rows.map((r) => ({ version: r.version, note: r.note, objects: r.objects, createdAt: r.created_at }));
}

/** Go back to a saved version: what is there now is kept as a version first, then the old scene becomes the newest one. */
export async function restoreVersion(userId: string, id: string, version: number, rev: number): Promise<Design> {
  const design = await getDesign(userId, id);
  if (!design) throw new DesignError(404, "not_found", "Design not found");
  if (design.rev !== rev) throw new DesignError(409, "stale", STALE);
  const old = await one<{ scene: unknown }>(`SELECT scene FROM studio3d_versions WHERE design_id = $1 AND version = $2`, [id, version]);
  if (!old) throw new DesignError(404, "not_found", "That version doesn't exist.");
  const kept = await saveScene(userId, id, design.scene, `before going back to v${version}`, rev);
  return saveScene(userId, id, sceneFrom(old.scene, EMPTY_SCENE), `back to v${version}`, kept.rev);
}

interface MessageRow {
  id: number;
  role: "user" | "assistant";
  content: string;
  meta: DesignMessage["meta"];
  created_at: string;
}
const toMessage = (r: MessageRow): DesignMessage => ({ id: r.id, role: r.role, content: r.content, meta: r.meta, createdAt: r.created_at });

export async function listMessages(designId: string, limit = 200): Promise<DesignMessage[]> {
  const rows = await query<MessageRow>(
    `SELECT * FROM (SELECT id, role, content, meta, created_at FROM studio3d_messages WHERE design_id = $1 ORDER BY id DESC LIMIT $2) m ORDER BY id`,
    [designId, limit],
  );
  return rows.map(toMessage);
}

export async function addMessage(designId: string, role: "user" | "assistant", content: string, meta: DesignMessage["meta"] = null): Promise<DesignMessage> {
  const row = await one<MessageRow>(
    `INSERT INTO studio3d_messages (design_id, role, content, meta) VALUES ($1, $2, $3, $4::jsonb) RETURNING id, role, content, meta, created_at`,
    [designId, role, content, meta ? JSON.stringify(meta) : null],
  );
  return toMessage(row!);
}
