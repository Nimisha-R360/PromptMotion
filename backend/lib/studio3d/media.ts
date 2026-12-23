import "server-only";
import fs from "node:fs";
import path from "node:path";
import { nanoid } from "nanoid";
import { DATA_DIR, exec, one, query } from "@/lib/db";
import { FileRejected, checkAudio, checkImage, checkVideo, sniffFile } from "@/lib/file-check";
import { DesignError } from "./designs";
import { isGlb, prepareGlb } from "./glb";
import { MY_ASSET, type Make, type Media, type MediaKind3d, type Vec3 } from "./scene-types";

/** 3D Studio · a user's own pictures, clips, sounds and models: uploads, and what Kie.ai makes (make.ts). */

export const STUDIO3D_DIR = path.join(DATA_DIR, "studio3d");
const MEDIA_DIR = path.join(STUDIO3D_DIR, "media");
const PARTS_DIR = path.join(STUDIO3D_DIR, "uploads");
export const MAX_UPLOAD = 50 * 1024 * 1024;
/** everything one user can keep */
const MAX_STORED = 2 * 1024 * 1024 * 1024;

export interface MediaRow {
  id: string;
  user_id: string;
  design_id: string | null;
  kind: MediaKind3d;
  source: "upload" | Make;
  name: string;
  status: Media["status"];
  stage: string | null;
  error: string | null;
  prompt: string | null;
  model: string | null;
  options: Record<string, unknown>;
  task_id: string | null;
  step: "image" | "model" | "video" | null;
  credits: string | null;
  spent: string;
  target: string | null;
  applied: boolean;
  file: string | null;
  source_file: string | null;
  mime: string | null;
  bytes: number;
  size: Vec3 | null;
  created_at: string;
}

export const toMedia = (r: MediaRow): Media => ({
  id: r.id,
  kind: r.kind,
  source: r.source,
  name: r.name,
  status: r.status,
  stage: r.stage,
  error: r.error,
  prompt: r.prompt,
  model: r.model,
  credits: r.credits === null ? null : Number(r.credits),
  size: r.size,
  bytes: r.bytes,
  url: r.status === "done" ? `/api/3d/media/${r.id}/file` : null,
  designId: r.design_id,
  target: r.target,
  applied: r.applied,
  createdAt: r.created_at,
});

export const listMedia = async (userId: string) => (await query<MediaRow>(`SELECT * FROM studio3d_media WHERE user_id = $1 ORDER BY created_at DESC LIMIT 500`, [userId])).map(toMedia);
export const mediaRow = (userId: string, id: string) => one<MediaRow>(`SELECT * FROM studio3d_media WHERE id = $1 AND user_id = $2`, [id, userId]);
/** the rows of `ids` that are this user's and finished */
export const mediaRows = (userId: string, ids: string[]) => query<MediaRow>(`SELECT * FROM studio3d_media WHERE user_id = $1 AND id = ANY($2) AND status = 'done'`, [userId, ids]);

/** where a row's file really is */
export const mediaPath = (file: string) => path.join(STUDIO3D_DIR, file);

/** Natural sizes of the user's own models, for placing them (an asset id "my-<media id>" → metres). */
export async function mySizes(userId: string): Promise<Map<string, { size: Vec3; name: string }>> {
  const rows = await query<{ id: string; size: Vec3; name: string }>(`SELECT id, size, name FROM studio3d_media WHERE user_id = $1 AND kind = 'model' AND status = 'done' AND size IS NOT NULL ORDER BY created_at DESC LIMIT 500`, [userId]);
  return new Map(rows.map((r) => [MY_ASSET + r.id, { size: r.size, name: r.name }]));
}

export async function updateMedia(id: string, set: Partial<Omit<MediaRow, "id">>) {
  const keys = Object.keys(set) as (keyof typeof set)[];
  const values = keys.map((k) => (k === "size" || k === "options" ? JSON.stringify(set[k]) : set[k]));
  await exec(`UPDATE studio3d_media SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1`, [id, ...values]);
}

/** Check a file's contents and keep it; returns what to store in its row. */
export async function storeFile(id: string, data: Buffer): Promise<{ kind: MediaKind3d; file: string; mime: string; bytes: number; size: Vec3 | null }> {
  let kind: MediaKind3d;
  let mime: string;
  let ext: string;
  let size: Vec3 | null = null;
  if (isGlb(data)) {
    ({ data, size } = await prepareGlb(data));
    [kind, mime, ext] = ["model", "model/gltf-binary", "glb"];
  } else {
    const type = sniffFile(data);
    if (!type) throw new FileRejected("it isn't a .glb model, picture, video clip or sound");
    const real = type.kind === "image" ? await checkImage(data) : type.kind === "audio" ? await checkAudio(data) : await checkVideo(data);
    [kind, mime, ext] = [real.kind, real.mime, real.ext];
  }
  const file = path.join("media", `${id}.${ext}`);
  await fs.promises.mkdir(MEDIA_DIR, { recursive: true });
  await fs.promises.writeFile(mediaPath(file), data);
  return { kind, file, mime, bytes: data.length, size };
}

/** parts of an upload that was never finished are removed after a day */
async function dropOldParts() {
  for (const dir of await fs.promises.readdir(PARTS_DIR).catch(() => [])) {
    const at = path.join(PARTS_DIR, dir);
    const stat = await fs.promises.stat(at).catch(() => null);
    if (stat && Date.now() - stat.mtimeMs > 24 * 3600_000) await fs.promises.rm(at, { recursive: true, force: true });
  }
}

/**
 * One part of an upload (parts come in order; the server takes at most 10 MB in one request). Returns null until the
 * last part, then the new media.
 */
export async function uploadPart(userId: string, v: { upload: string; index: number; total: number; name: string; designId: string | null; part: Buffer }): Promise<Media | null> {
  const dir = path.join(PARTS_DIR, `${Buffer.from(userId).toString("hex").slice(0, 80)}-${v.upload}`);
  if (v.index === 0) await dropOldParts();
  await fs.promises.mkdir(dir, { recursive: true });
  try {
    await fs.promises.writeFile(path.join(dir, String(v.index)), v.part);
    const parts = Array.from({ length: v.index + 1 }, (_, i) => path.join(dir, String(i)));
    const sizes = await Promise.all(parts.map((p) => fs.promises.stat(p).then((s) => s.size, () => -1)));
    if (sizes.includes(-1)) throw new DesignError(400, "missing_part", "Part of the file is missing. Upload it again.");
    if (sizes.reduce((a, b) => a + b, 0) > MAX_UPLOAD) throw new DesignError(413, "too_large", "That file is over 50 MB.");
    if (v.index < v.total - 1) return null;
    const used = await one<{ bytes: string }>(`SELECT coalesce(sum(bytes), 0) AS bytes FROM studio3d_media WHERE user_id = $1`, [userId]);
    if (Number(used?.bytes) > MAX_STORED) throw new DesignError(409, "storage_full", "Your 3D files take up more than 2 GB. Delete some first.");
    const data = Buffer.concat(await Promise.all(parts.map((p) => fs.promises.readFile(p))));
    const id = nanoid(12);
    const f = await storeFile(id, data);
    const name = v.name.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/\s+/g, " ").trim().slice(0, 80) || "File";
    const row = await one<MediaRow>(
      `INSERT INTO studio3d_media (id, user_id, design_id, kind, source, name, status, applied, file, mime, bytes, size)
       VALUES ($1, $2, (SELECT id FROM studio3d_designs WHERE id = $3 AND user_id = $2), $4, 'upload', $5, 'done', true, $6, $7, $8, $9::jsonb) RETURNING *`,
      [id, userId, v.designId, f.kind, name, f.file, f.mime, f.bytes, f.size && JSON.stringify(f.size)],
    );
    await fs.promises.rm(dir, { recursive: true, force: true });
    return toMedia(row!);
  } catch (e) {
    await fs.promises.rm(dir, { recursive: true, force: true });
    if (e instanceof FileRejected) throw new DesignError(415, "unsupported", `${v.name.slice(0, 80)} can't be used: ${e.message}.`);
    throw e;
  }
}

/** Delete a file, unless a design or a published build shows it. */
export async function deleteMedia(userId: string, id: string) {
  const row = await mediaRow(userId, id);
  if (!row) throw new DesignError(404, "not_found", "That file doesn't exist.");
  if (row.status === "running") throw new DesignError(409, "running", "It is still being made.");
  // ids are random and made of [\w-], so finding one in the text of a scene means it is used there
  const used = await one<{ title: string }>(
    `SELECT title FROM studio3d_designs WHERE user_id = $1 AND position($2 IN scene::text) > 0
     UNION ALL SELECT title FROM studio3d_builds WHERE user_id = $1 AND position($2 IN scene::text) > 0 LIMIT 1`,
    [userId, id],
  );
  if (used) throw new DesignError(409, "in_use", `"${row.name}" is used in "${used.title}". Take it out there first.`);
  await exec(`DELETE FROM studio3d_media WHERE id = $1`, [id]);
  for (const f of [row.file, row.source_file]) if (f) await fs.promises.rm(mediaPath(f), { force: true });
}
