import { NextResponse } from "next/server";
import { z } from "zod";
import { blockedReason } from "@agents/moderation";
import { apiError } from "@/lib/api";
import { denyProject, projectOwnerId } from "@/lib/access";
import { getProject } from "@/lib/data/projects";
import { exec } from "@/lib/db";
import { createFilm, getFilm, updateFilm } from "@/lib/film/data";
import { linkLibrary, mentionedCharacters } from "@/lib/film/library";
import { projectFilmId, syncFilmSlides } from "@/lib/film/project-link";
import { SHOT_SECONDS, type FilmCharacter, type FilmPlan, type FilmShot } from "@/lib/film/types";

export const runtime = "nodejs";

/**
 * The project's AI film (studio ↔ films link, lib/film/project-link.ts).
 *   GET   → { filmId } (null when the project has no AI shots yet)
 *   POST  { after, description } → adds an AI shot as a new slide after slide `after` (0-based; -1 = first) and
 *         answers with the project. The project's film is made the first time. "@Name" in the description brings in
 *         that character from the Characters library (its saved look and picture). Nothing is generated here: the
 *         picture and the clip are made (and paid for) from the AI shot panel.
 */
const Body = z.object({ after: z.number().int().min(-1), description: z.string().trim().min(3).max(800) });

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const denied = await denyProject(req, id);
  if (denied) return denied;
  return NextResponse.json({ filmId: await projectFilmId(id) });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const denied = await denyProject(req, id);
  if (denied) return denied;
  const project = await getProject(id);
  if (!project) return apiError(404, "not_found", "Project not found");
  if (project.stage !== "designing" && project.stage !== "complete") return apiError(409, "not_designing", "Approve the outline first, then add AI shots.");
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", "Describe the shot (what we see).");
  const { after, description } = parsed.data;
  const blocked = await blockedReason(description, "request");
  if (blocked) return apiError(422, "content_blocked", blocked);
  const owner = await projectOwnerId(id);
  if (!owner) return apiError(403, "no_owner", "AI shots need a project that belongs to a signed-in account.");

  // the project's film: made the first time (the first link wins if two requests race)
  let filmId = await projectFilmId(id);
  if (!filmId) {
    const film = await createFilm({ kind: "film", title: project.title || "AI shots", brief: "", style: "realistic", aspect: "16:9", userId: owner });
    const linked = await exec(`UPDATE films SET project_id = $2 WHERE id = $1 AND project_id IS NULL AND NOT EXISTS (SELECT 1 FROM films WHERE project_id = $2)`, [film.id, id]).catch(() => 0);
    if (!linked) await exec(`DELETE FROM films WHERE id = $1`, [film.id]);
    filmId = await projectFilmId(id);
    if (!filmId) return apiError(500, "no_film", "Couldn't set up the project's AI shots. Try again.");
  }
  const film = (await getFilm(filmId))!;
  const plan: FilmPlan = film.plan ?? { characters: [], shots: [] };

  // "@Name": the library character joins the film (once) and this shot's cast
  const library = await mentionedCharacters(filmId, description);
  const characters: FilmCharacter[] = [...plan.characters];
  const cast: string[] = [];
  for (const c of library) {
    let pc = characters.find((x) => x.name.toLowerCase() === c.name.toLowerCase());
    if (!pc) {
      pc = { id: `char-${c.characterId.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 20) || characters.length + 1}`, name: c.name, kind: "character", look: c.identity.slice(0, 600), voice: "" };
      characters.push(pc);
    }
    cast.push(pc.id);
  }

  const used = new Set(plan.shots.map((s) => s.id));
  let n = plan.shots.length + 1;
  while (used.has(`shot-${n}`)) n++;
  const shot: FilmShot = {
    id: `shot-${n}`,
    title: description.replace(/@/g, "").split(/[.,;!?\n]/)[0].trim().slice(0, 60) || `Shot ${n}`,
    action: description,
    camera: "",
    narration: "",
    dialogue: [],
    place: "",
    continuity: "",
    seconds: SHOT_SECONDS.default,
    cast,
  };
  const next = await linkLibrary(filmId, { characters, shots: [...plan.shots, shot] }, library);
  await updateFilm(filmId, { plan: next });
  await syncFilmSlides(filmId, { shotId: shot.id, after });
  return NextResponse.json(await getProject(id), { status: 201 });
}
