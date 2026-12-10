import "server-only";
import fs from "node:fs";
import path from "node:path";
import { one } from "@/lib/db";
import { listCharacters } from "@/lib/characters";
import { ensureLatestVersion, getVersion } from "@/lib/character-versions";
import { findMentions } from "@agents/services/video/mentions";
import { chooseItem, chosenItem, filmDir, insertItem } from "./data";
import type { FilmPlan } from "./types";

/**
 * The user's Characters library in AI films and pictures: "@Zephyr" in a message brings that character in, with the
 * look saved for it (its newest version, or "@Zephyr v2") and its reference picture.
 *
 *  - Before the director's turn: the mentioned characters' names and looks are added to what the director reads, so
 *    the shot list uses them by name.
 *  - After the turn: a plan character with the same name gets the saved look word for word (every picture and clip
 *    is written from it), and the saved picture becomes its chosen reference ("look"), as if the team had uploaded
 *    it, so every frame it's in is made from that picture. A character that already has a chosen picture keeps it.
 */

export interface LibraryCharacter {
  characterId: string;
  name: string;
  version: number;
  identity: string;
  /** the version's reference picture on this server, or null */
  file: string | null;
}

const ownerOf = async (filmId: string) => (await one<{ user_id: string | null }>(`SELECT user_id FROM films WHERE id = $1`, [filmId]))?.user_id ?? null;

/** The library characters a message mentions ("@Name", "@Name v2"), for the film's owner. */
export async function mentionedCharacters(filmId: string, message: string): Promise<LibraryCharacter[]> {
  const owner = await ownerOf(filmId);
  if (!owner || !message.includes("@")) return [];
  const characters = await listCharacters(owner);
  const out: LibraryCharacter[] = [];
  for (const m of findMentions([message], characters.map((c) => c.name))) {
    const c = characters.find((x) => x.name.toLowerCase() === m.name.toLowerCase());
    if (!c || out.some((x) => x.characterId === c.id)) continue;
    const v = (m.version ? await getVersion(c.id, m.version) : null) ?? (await ensureLatestVersion(owner, c.id));
    out.push({ characterId: c.id, name: c.name, version: v.version, identity: v.identity, file: v.file });
  }
  return out;
}

/** What the director reads with the message: the mentioned characters, by name, with their fixed looks. */
export function withLibrary(message: string, library: LibraryCharacter[]): string {
  if (!library.length) return message;
  const lines = library.map((c) => `- ${c.name}: ${c.identity}`);
  return `${message}\n\nCharacters from my Characters library (use each one with exactly this name; this is how they look):\n${lines.join("\n")}`;
}

/**
 * Tie the plan's characters to the mentioned library characters (same name): the saved look goes into the plan, and
 * the saved picture becomes the character's chosen reference. Returns the plan with the looks set (unchanged when
 * nothing matched).
 */
export async function linkLibrary(filmId: string, plan: FilmPlan, library: LibraryCharacter[]): Promise<FilmPlan> {
  if (!library.length) return plan;
  let changed = false;
  const characters = plan.characters.map((pc) => {
    const lib = library.find((c) => c.name.toLowerCase() === pc.name.toLowerCase());
    if (!lib || pc.kind === "place" || pc.kind === "product" || pc.look === lib.identity) return pc;
    changed = true;
    return { ...pc, look: lib.identity.slice(0, 600) };
  });
  for (const pc of characters) {
    const lib = library.find((c) => c.name.toLowerCase() === pc.name.toLowerCase());
    if (!lib?.file || pc.kind === "place" || pc.kind === "product" || !fs.existsSync(lib.file)) continue;
    if (await chosenItem(filmId, "look", pc.id)) continue;
    const dest = path.join(filmDir(filmId), `library-${lib.characterId}-v${lib.version}${path.extname(lib.file) || ".png"}`);
    await fs.promises.mkdir(path.dirname(dest), { recursive: true });
    await fs.promises.copyFile(lib.file, dest);
    const row = await insertItem({ filmId, kind: "look", target: pc.id, status: "done", source: "upload", model: null, prompt: `@${lib.name} v${lib.version} (Characters library)`, file: dest, mime: /\.jpe?g$/i.test(dest) ? "image/jpeg" : /\.webp$/i.test(dest) ? "image/webp" : "image/png" });
    await chooseItem(filmId, row.id);
  }
  return changed ? { ...plan, characters } : plan;
}
