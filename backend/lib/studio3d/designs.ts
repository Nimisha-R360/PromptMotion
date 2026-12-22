import "server-only";
import { nanoid } from "nanoid";
import { exec, one, query, tx } from "@/lib/db";
import { sceneFrom } from "./ops";
import { EMPTY_SCENE, type Design, type DesignMessage, type DesignSummary, type Scene } from "./scene-types";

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
  created_at: string;
  updated_at: string;
}
const toDesign = (r: Row): Design => ({
  id: r.id,
  title: r.title,
  scene: sceneFrom(r.scene, EMPTY_SCENE),
  version: r.version,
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
      `INSERT INTO studio3d_designs (id, user_id, title, scene) VALUES ($1, $2, $3, $4::jsonb) RETURNING id, title, scene, version, created_at, updated_at`,
      [id, userId, name, scene],
      db,
    );
    await exec(`INSERT INTO studio3d_versions (design_id, version, scene, note) VALUES ($1, 1, $2::jsonb, 'empty scene')`, [id, scene], db);
    return toDesign(row!);
  });
}

export async function getDesign(userId: string, id: string): Promise<Design | null> {
  const row = await one<Row>(`SELECT id, title, scene, version, created_at, updated_at FROM studio3d_designs WHERE id = $1 AND user_id = $2`, [id, userId]);
  return row ? toDesign(row) : null;
}

export async function renameDesign(userId: string, id: string, title: string): Promise<Design | null> {
  const name = cleanTitle(title);
  if (!name) throw new DesignError(400, "invalid_title", "Give the design a name.");
  const row = await one<Row>(
    `UPDATE studio3d_designs SET title = $3, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING id, title, scene, version, created_at, updated_at`,
    [id, userId, name],
  );
  return row ? toDesign(row) : null;
}

export async function deleteDesign(userId: string, id: string): Promise<boolean> {
  return (await exec(`DELETE FROM studio3d_designs WHERE id = $1 AND user_id = $2`, [id, userId])) > 0;
}

/** Save a new scene as the design's next version. */
export async function saveScene(userId: string, id: string, scene: Scene, note: string): Promise<Design> {
  return tx(async (db) => {
    const row = await one<Row>(
      `UPDATE studio3d_designs SET scene = $3::jsonb, version = version + 1, updated_at = now()
        WHERE id = $1 AND user_id = $2 RETURNING id, title, scene, version, created_at, updated_at`,
      [id, userId, JSON.stringify(scene)],
      db,
    );
    if (!row) throw new DesignError(404, "not_found", "Design not found");
    await exec(`INSERT INTO studio3d_versions (design_id, version, scene, note) VALUES ($1, $2, $3::jsonb, $4)`, [id, row.version, JSON.stringify(scene), note.slice(0, 200)], db);
    return toDesign(row);
  });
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
