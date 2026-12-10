import "server-only";
import fs from "node:fs";
import path from "node:path";
import { nanoid } from "nanoid";
import sharp from "sharp";
import { DATA_DIR, one, query } from "@/lib/db";
import { MediaRejectedError, mediaMime, safeMedia } from "@/lib/assets";
import { VOICE_IDS } from "@/lib/voice/voices";

/**
 * Reusable characters (Google Flow's "ingredients"): a user creates a character once — a name, a written look and a
 * reference image — and keeps it in their character library (the Characters page). Characters belong to a user, not
 * to a video; the image agent will use them later to keep a character the same across generated shots.
 */

export interface Character {
  id: string;
  name: string;
  description: string;
  /** the character's voice (a voice id from lib/voice/voices.ts), or null for none */
  voice: string | null;
  /** optional character info: personality, quirks, mannerisms */
  info: string;
  /** address of the reference image, or null when it has none yet */
  image: string | null;
  createdAt: string;
  updatedAt: string;
}

const DIR = path.join(DATA_DIR, "characters");
export const MAX_NAME = 60;
export const MAX_DESCRIPTION = 600;
export const MAX_INFO = 1000;
/** per user */
export const MAX_CHARACTERS = 50;
/** a reference image upload */
export const MAX_IMAGE = 20 * 1024 * 1024;

export class CharacterError extends Error {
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
  name: string;
  description: string;
  voice: string | null;
  info: string;
  file: string | null;
  created_at: string;
  updated_at: string;
}

const toCharacter = (r: Row): Character => ({
  id: r.id,
  name: r.name,
  description: r.description,
  voice: r.voice,
  info: r.info,
  // the update time busts the browser's cache when the image is replaced
  image: r.file ? `/api/characters/${encodeURIComponent(r.id)}/image?v=${encodeURIComponent(r.updated_at)}` : null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const clean = (s: string | undefined, max: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * A reference image as a PNG: the real contents are checked (any image the app accepts, SVGs rendered), and it is
 * re-encoded (no metadata) and scaled to at most 1536 px, a size every generation model accepts.
 */
export async function referencePng(data: Buffer, mime: string): Promise<Buffer> {
  if (!mime.startsWith("image/")) throw new MediaRejectedError("it is not an image");
  const safe = await safeMedia(data, mime);
  try {
    return await sharp(safe.data, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize({ width: 1536, height: 1536, fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer();
  } catch {
    throw new MediaRejectedError("the image could not be read");
  }
}

/** A form's image file as a reference PNG (CharacterError when it is too large or not a usable image). */
export async function imageFromUpload(file: File): Promise<Buffer> {
  if (file.size > MAX_IMAGE) throw new CharacterError(413, "too_large", "That image is larger than 20 MB.");
  const mime = mediaMime(file.name);
  if (!mime?.startsWith("image/")) throw new CharacterError(400, "unsupported", `${file.name} isn't an image: use a .png, .jpg or .webp file.`);
  try {
    return await referencePng(Buffer.from(await file.arrayBuffer()), mime);
  } catch (e) {
    if (e instanceof MediaRejectedError) throw new CharacterError(400, "unsupported", `${file.name} can't be used (${e.message}).`);
    throw e;
  }
}

async function writeImage(id: string, png: Buffer): Promise<string> {
  fs.mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, `${id}-${nanoid(6)}.png`);
  await fs.promises.writeFile(file, png);
  return file;
}

const removeFile = (file: string | null | undefined) => file && fs.rmSync(file, { force: true });

export async function listCharacters(userId: string): Promise<Character[]> {
  const rows = await query<Row>(`SELECT id, name, description, voice, info, file, created_at, updated_at FROM characters WHERE user_id = $1 ORDER BY created_at`, [userId]);
  return rows.map(toCharacter);
}

export async function getCharacter(userId: string, id: string): Promise<Character | null> {
  const row = await one<Row>(`SELECT id, name, description, voice, info, file, created_at, updated_at FROM characters WHERE id = $1 AND user_id = $2`, [id, userId]);
  return row ? toCharacter(row) : null;
}

/** a stored voice: a known voice id, else none */
const cleanVoice = (v: string | null | undefined) => (v && (VOICE_IDS as readonly string[]).includes(v) ? v : null);

export async function createCharacter(userId: string, input: { name: string; description?: string; voice?: string | null; info?: string; image?: Buffer }): Promise<Character> {
  const name = clean(input.name, MAX_NAME);
  if (!name) throw new CharacterError(400, "invalid_name", "Give the character a name.");
  const count = (await one<{ n: number }>(`SELECT COUNT(*) AS n FROM characters WHERE user_id = $1`, [userId]))?.n ?? 0;
  if (count >= MAX_CHARACTERS) throw new CharacterError(409, "too_many", `You can keep up to ${MAX_CHARACTERS} characters: delete one first.`);
  const id = nanoid(12);
  const file = input.image ? await writeImage(id, input.image) : null;
  try {
    const row = await one<Row>(
      `INSERT INTO characters (id, user_id, name, description, file, voice, info) VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, name, description, voice, info, file, created_at, updated_at`,
      [id, userId, name, clean(input.description, MAX_DESCRIPTION), file, cleanVoice(input.voice), (input.info ?? "").trim().slice(0, MAX_INFO)],
    );
    return toCharacter(row!);
  } catch (e) {
    removeFile(file);
    throw e;
  }
}

/** Change a character's name, look or image (`image: null` removes it). */
export async function updateCharacter(userId: string, id: string, patch: { name?: string; description?: string; voice?: string | null; info?: string; image?: Buffer | null }): Promise<Character> {
  const old = await one<{ file: string | null }>(`SELECT file FROM characters WHERE id = $1 AND user_id = $2`, [id, userId]);
  if (!old) throw new CharacterError(404, "not_found", "Character not found");
  const name = patch.name === undefined ? undefined : clean(patch.name, MAX_NAME);
  if (name === "") throw new CharacterError(400, "invalid_name", "Give the character a name.");
  const file = patch.image === undefined ? old.file : patch.image ? await writeImage(id, patch.image) : null;
  const row = await one<Row>(
    `UPDATE characters SET name = COALESCE($3, name), description = COALESCE($4, description), file = $5,
       voice = CASE WHEN $6 THEN $7 ELSE voice END, info = COALESCE($8, info), updated_at = now()
     WHERE id = $1 AND user_id = $2 RETURNING id, name, description, voice, info, file, created_at, updated_at`,
    [
      id,
      userId,
      name ?? null,
      patch.description === undefined ? null : clean(patch.description, MAX_DESCRIPTION),
      file,
      patch.voice !== undefined,
      cleanVoice(patch.voice),
      patch.info === undefined ? null : patch.info.trim().slice(0, MAX_INFO),
    ],
  );
  if (file !== old.file) removeFile(old.file);
  return toCharacter(row!);
}

export async function deleteCharacter(userId: string, id: string): Promise<boolean> {
  const row = await one<{ file: string | null }>(`DELETE FROM characters WHERE id = $1 AND user_id = $2 RETURNING file`, [id, userId]);
  if (!row) return false;
  removeFile(row.file);
  return true;
}

/** The stored reference image (served to the Characters page; the id is unguessable, like project media). */
export async function characterImageFile(id: string): Promise<string | null> {
  const row = await one<{ file: string | null }>(`SELECT file FROM characters WHERE id = $1`, [id]);
  return row?.file && fs.existsSync(row.file) ? row.file : null;
}
