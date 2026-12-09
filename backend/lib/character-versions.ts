import "server-only";
import fs from "node:fs";
import path from "node:path";
import { nanoid } from "nanoid";
import { DATA_DIR, exec, one, query, tx } from "@/lib/db";
import { CharacterError, MAX_DESCRIPTION } from "@/lib/characters";

/**
 * Versioned characters (user memory · long-term) and the candidates ("takes") the character service generates before
 * the user picks one.
 *
 *  - A version freezes a look: the identity text (inserted verbatim into every prompt that uses the character), the
 *    reference image (its own copy: replacing the character's picture never changes an old version), seed and model.
 *  - Videos pin a version (project_cast), so a video made with "@Maya v2" stays reproducible after Maya changes.
 *  - A character made before versions existed gets version 1 from its current name, description and picture the first
 *    time a version is needed.
 */

const VERSION_DIR = path.join(DATA_DIR, "characters", "versions");
const TAKE_DIR = path.join(DATA_DIR, "characters", "takes");

export interface CharacterVersion {
  characterId: string;
  version: number;
  identity: string;
  spec: Record<string, unknown> | null;
  /** stored reference image (server path) or null */
  file: string | null;
  model: string | null;
  seed: number | null;
  prompt: string | null;
  promptVersion: string | null;
  createdAt: string;
}

interface VersionRow {
  character_id: string;
  version: number;
  identity: string;
  spec: Record<string, unknown> | null;
  file: string | null;
  model: string | null;
  seed: string | number | null;
  prompt: string | null;
  prompt_version: string | null;
  created_at: string;
}

const COLS = `character_id, version, identity, spec, file, model, seed, prompt, prompt_version, created_at`;
const mapVersion = (r: VersionRow): CharacterVersion => ({
  characterId: r.character_id,
  version: r.version,
  identity: r.identity,
  spec: r.spec,
  file: r.file,
  model: r.model,
  seed: r.seed == null ? null : Number(r.seed),
  prompt: r.prompt,
  promptVersion: r.prompt_version,
  createdAt: r.created_at,
});

/** What the browser may see of a version (no server paths). */
export const publicVersion = (v: CharacterVersion) => ({
  version: v.version,
  identity: v.identity,
  image: v.file ? `/api/characters/${encodeURIComponent(v.characterId)}/versions/${v.version}/image` : null,
  model: v.model,
  seed: v.seed,
  promptVersion: v.promptVersion,
  createdAt: v.createdAt,
});

async function copyImage(characterId: string, from: string | null): Promise<string | null> {
  if (!from || !fs.existsSync(from)) return null;
  fs.mkdirSync(VERSION_DIR, { recursive: true });
  const file = path.join(VERSION_DIR, `${characterId}-${nanoid(8)}.png`);
  await fs.promises.copyFile(from, file);
  return file;
}

async function writeImage(characterId: string, png: Buffer): Promise<string> {
  fs.mkdirSync(VERSION_DIR, { recursive: true });
  const file = path.join(VERSION_DIR, `${characterId}-${nanoid(8)}.png`);
  await fs.promises.writeFile(file, png);
  return file;
}

/** A character of this user (id, name, description, picture), or null. */
export async function ownedCharacter(userId: string, characterId: string) {
  return one<{ id: string; name: string; description: string; file: string | null }>(`SELECT id, name, description, file FROM characters WHERE id = $1 AND user_id = $2`, [
    characterId,
    userId,
  ]);
}

export async function listVersions(userId: string, characterId: string): Promise<CharacterVersion[]> {
  if (!(await ownedCharacter(userId, characterId))) throw new CharacterError(404, "not_found", "Character not found");
  return (await query<VersionRow>(`SELECT ${COLS} FROM character_versions WHERE character_id = $1 ORDER BY version DESC`, [characterId])).map(mapVersion);
}

export async function getVersion(characterId: string, version: number): Promise<CharacterVersion | null> {
  const row = await one<VersionRow>(`SELECT ${COLS} FROM character_versions WHERE character_id = $1 AND version = $2`, [characterId, version]);
  return row ? mapVersion(row) : null;
}

/** The newest version, creating version 1 from the character as it is when it has none yet. */
export async function ensureLatestVersion(userId: string, characterId: string): Promise<CharacterVersion> {
  const latest = await one<VersionRow>(`SELECT ${COLS} FROM character_versions WHERE character_id = $1 ORDER BY version DESC LIMIT 1`, [characterId]);
  if (latest) return mapVersion(latest);
  const c = await ownedCharacter(userId, characterId);
  if (!c) throw new CharacterError(404, "not_found", "Character not found");
  const file = await copyImage(characterId, c.file);
  const identity = (c.description.trim() || c.name).slice(0, MAX_DESCRIPTION);
  const row = await one<VersionRow>(
    `INSERT INTO character_versions (character_id, version, identity, file) VALUES ($1, 1, $2, $3)
     ON CONFLICT (character_id, version) DO NOTHING RETURNING ${COLS}`,
    [characterId, identity, file],
  );
  if (row) return mapVersion(row);
  // another request created it at the same moment
  if (file) fs.rmSync(file, { force: true });
  return mapVersion((await one<VersionRow>(`SELECT ${COLS} FROM character_versions WHERE character_id = $1 AND version = 1`, [characterId]))!);
}

export interface NewVersion {
  identity: string;
  spec: Record<string, unknown>;
  png: Buffer;
  model: string;
  seed: number | null;
  prompt: string;
  promptVersion: string;
}

/**
 * Save a new look as the character's next version and make it the character's current picture and description.
 * A character without versions first gets its current look as version 1, so nothing is lost (`baseline: false` skips
 * that for a character that was just created for this look).
 */
export async function addVersion(userId: string, characterId: string, v: NewVersion, opts: { baseline?: boolean } = {}): Promise<CharacterVersion> {
  // keep the look it has now as version 1 first (not for a character created for this version)
  if (opts.baseline !== false) await ensureLatestVersion(userId, characterId);
  const versionFile = await writeImage(characterId, v.png);
  const currentFile = await writeImage(characterId, v.png);
  try {
    const { row, oldFile } = await tx(async (db) => {
      const c = await one<{ file: string | null }>(`SELECT file FROM characters WHERE id = $1 AND user_id = $2 FOR UPDATE`, [characterId, userId], db);
      if (!c) throw new CharacterError(404, "not_found", "Character not found");
      const row = await one<VersionRow>(
        `INSERT INTO character_versions (character_id, version, identity, spec, file, model, seed, prompt, prompt_version)
         SELECT $1, COALESCE(MAX(version), 0) + 1, $2, $3::jsonb, $4, $5, $6, $7, $8 FROM character_versions WHERE character_id = $1
         RETURNING ${COLS}`,
        [characterId, v.identity.slice(0, MAX_DESCRIPTION), JSON.stringify(v.spec), versionFile, v.model, v.seed, v.prompt, v.promptVersion],
        db,
      );
      await exec(`UPDATE characters SET file = $2, description = $3, updated_at = now() WHERE id = $1`, [characterId, currentFile, v.identity.slice(0, MAX_DESCRIPTION)], db);
      return { row: row!, oldFile: c.file };
    });
    if (oldFile && oldFile !== currentFile) fs.rmSync(oldFile, { force: true });
    return mapVersion(row);
  } catch (e) {
    fs.rmSync(versionFile, { force: true });
    fs.rmSync(currentFile, { force: true });
    throw e;
  }
}

/** A version's reference image (server path), for the image route. The character id is unguessable. */
export async function versionImageFile(characterId: string, version: number): Promise<string | null> {
  const row = await one<{ file: string | null }>(`SELECT file FROM character_versions WHERE character_id = $1 AND version = $2`, [characterId, version]);
  return row?.file && fs.existsSync(row.file) ? row.file : null;
}

// ───────────── takes: generated candidates waiting for the user's pick ─────────────

export interface CharacterTake {
  id: string;
  userId: string;
  characterId: string | null;
  batchId: string;
  file: string;
  identity: string;
  spec: Record<string, unknown>;
  name: string;
  prompt: string;
  promptVersion: string;
  model: string;
  seed: number | null;
  createdAt: string;
  expiresAt: string;
}

interface TakeRow {
  id: string;
  user_id: string;
  character_id: string | null;
  batch_id: string;
  file: string;
  identity: string;
  spec: Record<string, unknown>;
  name: string;
  prompt: string;
  prompt_version: string;
  model: string;
  seed: string | number | null;
  created_at: string;
  expires_at: string;
}

const mapTake = (r: TakeRow): CharacterTake => ({
  id: r.id,
  userId: r.user_id,
  characterId: r.character_id,
  batchId: r.batch_id,
  file: r.file,
  identity: r.identity,
  spec: r.spec,
  name: r.name,
  prompt: r.prompt,
  promptVersion: r.prompt_version,
  model: r.model,
  seed: r.seed == null ? null : Number(r.seed),
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});

export const publicTake = (t: CharacterTake) => ({
  id: t.id,
  batchId: t.batchId,
  characterId: t.characterId,
  name: t.name,
  identity: t.identity,
  image: `/api/characters/takes/${encodeURIComponent(t.id)}/image`,
  model: t.model,
  seed: t.seed,
  promptVersion: t.promptVersion,
  expiresAt: t.expiresAt,
});

export async function saveTake(t: Omit<CharacterTake, "id" | "file" | "createdAt" | "expiresAt"> & { png: Buffer }): Promise<CharacterTake> {
  fs.mkdirSync(TAKE_DIR, { recursive: true });
  const id = nanoid(16);
  const file = path.join(TAKE_DIR, `${id}.png`);
  await fs.promises.writeFile(file, t.png);
  try {
    const row = await one<TakeRow>(
      `INSERT INTO character_takes (id, user_id, character_id, batch_id, file, identity, spec, name, prompt, prompt_version, model, seed)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12) RETURNING *`,
      [id, t.userId, t.characterId, t.batchId, file, t.identity, JSON.stringify(t.spec), t.name, t.prompt, t.promptVersion, t.model, t.seed],
    );
    return mapTake(row!);
  } catch (e) {
    fs.rmSync(file, { force: true });
    throw e;
  }
}

export async function getTake(userId: string, takeId: string): Promise<CharacterTake | null> {
  const row = await one<TakeRow>(`SELECT * FROM character_takes WHERE id = $1 AND user_id = $2 AND expires_at > now()`, [takeId, userId]);
  return row ? mapTake(row) : null;
}

/** Remove a take that was picked (its picture now lives in the character's version). */
export async function deleteTake(takeId: string): Promise<void> {
  const row = await one<{ file: string }>(`DELETE FROM character_takes WHERE id = $1 RETURNING file`, [takeId]);
  if (row) fs.rmSync(row.file, { force: true });
}

/** A take's picture (server path), for the image route. Take ids are unguessable and expire after a day. */
export async function takeImageFile(takeId: string): Promise<string | null> {
  const row = await one<{ file: string }>(`SELECT file FROM character_takes WHERE id = $1 AND expires_at > now()`, [takeId]);
  return row && fs.existsSync(row.file) ? row.file : null;
}

/** Remove expired takes (rows and files). */
export async function pruneTakes(): Promise<number> {
  const rows = await query<{ file: string }>(`DELETE FROM character_takes WHERE expires_at <= now() RETURNING file`);
  for (const r of rows) fs.rmSync(r.file, { force: true });
  return rows.length;
}
