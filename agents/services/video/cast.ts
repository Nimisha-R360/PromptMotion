import "server-only";
import fs from "node:fs";
import { exec, query } from "@backend/lib/db";
import { ensureLatestVersion, getVersion, type CharacterVersion } from "@backend/lib/character-versions";
import type { CastMember } from "@agents/services/compiler";
import { findMentions } from "./mentions";

/**
 * Cast (video service): which of the user's characters appear in this video, at which PINNED version. Deterministic,
 * no model. The first time a project uses "@Maya" it pins Maya's newest version; later changes to Maya don't change
 * this video. "@Maya v1" pins that version explicitly. Projects without an owner have no characters.
 */

export interface ResolvedCast {
  members: CastMember[];
  /** reference picture per character id (for the critic's likeness check) */
  references: Map<string, { data: Buffer; mime: string }>;
}

const EMPTY: ResolvedCast = { members: [], references: new Map() };

export async function resolveCast(projectId: string, userId: string | null, texts: (string | undefined | null)[]): Promise<ResolvedCast> {
  if (!userId) return EMPTY;
  const characters = await query<{ id: string; name: string }>(`SELECT id, name FROM characters WHERE user_id = $1`, [userId]);
  const pinned = new Map(
    (await query<{ character_id: string; version: number }>(`SELECT character_id, version FROM project_cast WHERE project_id = $1`, [projectId])).map((r) => [
      r.character_id,
      r.version,
    ]),
  );
  const byName = new Map(characters.map((c) => [c.name.toLowerCase(), c]));
  // characters named in these texts, plus those already pinned for the video (named earlier, e.g. in the request)
  const wanted = new Map<string, number | undefined>();
  for (const m of findMentions(texts, characters.map((c) => c.name))) {
    const c = byName.get(m.name.toLowerCase());
    if (c) wanted.set(c.id, m.version);
  }
  for (const id of pinned.keys()) if (!wanted.has(id) && characters.some((c) => c.id === id)) wanted.set(id, undefined);
  if (!wanted.size) return EMPTY;

  const members: CastMember[] = [];
  const references = new Map<string, { data: Buffer; mime: string }>();
  for (const [characterId, asked] of wanted) {
    const c = characters.find((x) => x.id === characterId)!;
    let version: CharacterVersion | null = null;
    if (asked) version = await getVersion(characterId, asked);
    if (!version && pinned.has(characterId)) version = await getVersion(characterId, pinned.get(characterId)!);
    version ??= await ensureLatestVersion(userId, characterId);
    if (pinned.get(characterId) !== version.version) {
      await exec(
        `INSERT INTO project_cast (project_id, character_id, version) VALUES ($1, $2, $3)
         ON CONFLICT (project_id, character_id) DO UPDATE SET version = excluded.version, pinned_at = now()`,
        [projectId, characterId, version.version],
      );
    }
    members.push({ handle: `@${c.name}`, name: c.name, characterId, version: version.version, identity: version.identity });
    if (version.file && fs.existsSync(version.file)) references.set(characterId, { data: await fs.promises.readFile(version.file), mime: "image/png" });
  }
  return { members, references };
}

/** The project's pinned cast (character id + version), for the endplay's manifest. */
export async function pinnedCast(projectId: string): Promise<{ characterId: string; name: string; version: number }[]> {
  return query<{ characterId: string; name: string; version: number }>(
    `SELECT pc.character_id AS "characterId", c.name, pc.version FROM project_cast pc JOIN characters c ON c.id = pc.character_id WHERE pc.project_id = $1 ORDER BY c.name`,
    [projectId],
  );
}
