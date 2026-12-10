import "server-only";
import fs from "node:fs";
import { exec, one, query } from "@/lib/db";
import { deleteAsset, saveAsset } from "@/lib/assets";
import { createProject, deleteSlideAt, getProject, insertSlideAfter, patchSlideSpec, setSlideStatus, updateSlideBrief } from "@/lib/data/projects";
import type { SlideSpec } from "@/runtime/types";
import type { Project, SlideBrief } from "@/lib/types";
import { chosenItem, getFilm } from "./data";
import type { Film, FilmShot } from "./types";

/**
 * Studio ↔ AI films (unification steps 3 and 4: link, don't copy). A film belongs to one project, and each of its shots
 * is a slide there, so slides and film shots share one timeline, one order, one player and one export:
 *
 *  - the slide links to the shot (`brief.film = {filmId, shotId}`); the film keeps the shot's data, its versions and
 *    its conversation with the film director (agents/film.ts, unchanged)
 *  - its design comes from the shot's chosen result: a chosen clip plays full-frame (`fullFrame` + `image`), else a
 *    chosen picture fills the slide (`backdrop`); with neither it is a placeholder (no design) until one is made
 *  - the chosen file is copied into the project's assets (the player and the export only use project files);
 *    a chosen result counts as approved: choosing it is the person's decision, as in the Films screen
 *  - the slide designer never designs these slides (agents/actions.ts designSlide refuses them)
 *
 * syncFilmSlides runs after anything that changes what a shot shows: a director turn (shots added or removed),
 * a result made or chosen, a version removed, the studio's "AI shot" button, and the one-off backfill.
 */

/** The project a film is linked to (null: none yet). */
export async function filmProjectId(filmId: string): Promise<string | null> {
  return (await one<{ project_id: string | null }>(`SELECT project_id FROM films WHERE id = $1`, [filmId]))?.project_id ?? null;
}

/** The film linked to a project (null: none). */
export async function projectFilmId(projectId: string): Promise<string | null> {
  return (await one<{ id: string }>(`SELECT id FROM films WHERE project_id = $1`, [projectId]))?.id ?? null;
}

/**
 * The film's project, made when it has none yet and the film has shots: same title, owner and brief, already at the
 * design stage (its slides are the shots). Returns null for a film without shots (nothing to show yet).
 */
export async function ensureFilmProject(filmId: string): Promise<string | null> {
  const existing = await filmProjectId(filmId);
  // a project in the Trash stays the film's project (nothing is synced into it, and no second one is made)
  if (existing) return (await one(`SELECT 1 FROM projects WHERE id = $1 AND deleted_at IS NULL`, [existing])) ? existing : null;
  const film = await getFilm(filmId);
  if (!film?.plan?.shots.length) return null;
  const owner = (await one<{ user_id: string | null }>(`SELECT user_id FROM films WHERE id = $1`, [filmId]))?.user_id ?? null;
  const projectId = await createProject({ title: film.title || "AI film", mode: "prompt", prompt: film.brief.slice(0, 8000), stage: "designing", userId: owner });
  // another request may have linked it at the same moment: the first link wins, the spare project goes
  const linked = await one<{ id: string }>(`UPDATE films SET project_id = $2 WHERE id = $1 AND project_id IS NULL RETURNING id`, [filmId, projectId]);
  if (!linked) {
    await exec(`DELETE FROM projects WHERE id = $1`, [projectId]);
    return filmProjectId(filmId);
  }
  return projectId;
}

/** a film's slides are changed one sync at a time (slide positions shift while it runs) */
declare global {
  var __pmFilmSync: Map<string, Promise<unknown>> | undefined;
}
const syncing = (globalThis.__pmFilmSync ??= new Map());
function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = syncing.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  syncing.set(key, next);
  void next.finally(() => syncing.get(key) === next && syncing.delete(key)).catch(() => {});
  return next;
}

const isFilmSlide = (b: SlideBrief, filmId: string) => b.film?.filmId === filmId;

/** a slide shows no animated design of its own: the shot's picture / clip is the scene */
const QUIET: SlideSpec["animations"] = { title: "", body: "", items: "", number: "", chart: "", background: "", decor: "", transition: "" };

/**
 * Bring the film's slides in its project up to date: slides for new shots (placed after the slide of the shot before
 * it, or `place.after` for the shot just added from the studio), no slide for a shot taken out of the film, and each
 * slide showing its shot's chosen clip or picture. Returns the project id (null: the film has no project).
 */
export function syncFilmSlides(filmId: string, place?: { shotId: string; after: number }): Promise<string | null> {
  return serial(filmId, async () => {
    const projectId = await ensureFilmProject(filmId);
    const film = await getFilm(filmId);
    if (!projectId || !film?.plan) return projectId;
    const shots = film.plan.shots;
    let project = (await getProject(projectId))!;

    // 1. shots no longer in the film: their slides go (highest position first, so the others keep theirs)
    const gone = project.slides.filter((s) => isFilmSlide(s.brief, filmId) && !shots.some((x) => x.id === s.brief.film!.shotId)).sort((a, b) => b.index - a.index);
    for (const s of gone) {
      await deleteSlideAt(projectId, s.index);
      await dropMedia(projectId, s.brief, s.spec);
    }
    if (gone.length) project = (await getProject(projectId))!;

    // 2. shots without a slide yet (each shot once: a slide the person removed isn't added back)
    for (const [k, shot] of shots.entries()) {
      const claimed = await one(`INSERT INTO film_shot_links (film_id, shot_id, project_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING shot_id`, [filmId, shot.id, projectId]);
      if (!claimed) continue;
      const after = place?.shotId === shot.id ? Math.min(place.after, project.slides.length - 1) : afterShot(project, filmId, shots.slice(0, k));
      await insertSlideAfter(projectId, after, { title: shot.title, goal: shot.action, film: { filmId, shotId: shot.id } }, null);
      await setSlideStatus(projectId, after + 1, "pending");
      project = (await getProject(projectId))!;
    }

    // 3. every slide shows its shot's chosen clip, else its chosen picture
    for (const s of project.slides) {
      if (!isFilmSlide(s.brief, filmId)) continue;
      const shot = shots.find((x) => x.id === s.brief.film!.shotId);
      if (shot) await showShot(projectId, s.index, s.brief, s.spec, film, shot);
    }
    return projectId;
  });
}

/** where a new shot's slide goes: after the slide of the nearest earlier shot of the film, else at the end */
function afterShot(project: Project, filmId: string, earlier: FilmShot[]): number {
  for (const shot of [...earlier].reverse()) {
    const s = project.slides.find((x) => isFilmSlide(x.brief, filmId) && x.brief.film!.shotId === shot.id);
    if (s) return s.index;
  }
  return project.slides.length - 1;
}

async function showShot(projectId: string, index: number, brief: SlideBrief, spec: SlideSpec | null, film: Film, shot: FilmShot) {
  const clip = await chosenItem(film.id, "clip", shot.id);
  const frame = await chosenItem(film.id, "frame", shot.id);
  const show = clip?.file && fs.existsSync(clip.file) ? clip : frame?.file && fs.existsSync(frame.file) ? frame : null;
  // the shot's narration recording, as the slide's voiceover (it plays and is captioned like any slide's voiceover)
  const said = await chosenItem(film.id, "voice", shot.id);
  const voice = said?.file && fs.existsSync(said.file) && shot.narration.trim() ? said : null;
  const title = shot.title.slice(0, 120);
  if (!show) {
    if (brief.title !== title) await updateSlideBrief(projectId, index, { ...brief, title, goal: shot.action });
    return;
  }
  if (brief.film?.item === show.id && (brief.film.voice ?? null) === (voice?.id ?? null) && spec) {
    if (brief.title !== title) await updateSlideBrief(projectId, index, { ...brief, title, goal: shot.action });
    return;
  }
  const name = `${film.title} · ${shot.title}`.slice(0, 200);
  const ref = await saveAsset(projectId, await fs.promises.readFile(show.file!), show.mime ?? (show.kind === "clip" ? "video/mp4" : "image/jpeg"), name, "film");
  const poster =
    show.kind === "clip" && frame?.file && fs.existsSync(frame.file) ? await saveAsset(projectId, await fs.promises.readFile(frame.file), frame.mime ?? "image/jpeg", `${name} (still)`, "film") : show.kind === "clip" ? undefined : ref;
  const seconds = Number(show.seconds) || shot.seconds;
  let spoken: Pick<SlideSpec, "narration" | "narrationEdited" | "voice"> = {};
  if (voice) {
    const src = await saveAsset(projectId, await fs.promises.readFile(voice.file!), voice.mime ?? "audio/mpeg", `${name} (narration)`, "film");
    const duration = Math.max(0.1, Number(voice.seconds) || shot.seconds);
    const text = shot.narration.trim().slice(0, 2000);
    spoken = { narration: text, narrationEdited: true, voice: { src, duration, text, voice: "film", speed: 1, captions: [{ text, start: 0, end: duration }] } };
  }
  const next: SlideSpec =
    show.kind === "clip"
      ? { layout: "hero", title: "", fullFrame: true, image: ref, imageAlt: shot.action.slice(0, 300), animations: QUIET, duration: Math.max(1, Math.round(seconds * 10) / 10), ...spoken }
      : { layout: "hero", title: "", imageAlt: shot.action.slice(0, 300), backdrop: { src: ref, source: "upload", kind: "image", id: 0, query: shot.title, duration: 0 }, animations: QUIET, duration: shot.seconds, ...spoken };
  await updateSlideBrief(projectId, index, {
    ...brief,
    title,
    goal: shot.action,
    film: { filmId: film.id, shotId: shot.id, item: show.id, ...(poster ? { poster } : {}), ...(voice ? { voice: voice.id } : {}) },
  });
  await patchSlideSpec(projectId, index, next);
  await setSlideStatus(projectId, index, "approved");
  // the copies of what it showed before
  await dropMedia(projectId, brief, spec);
}

/** the project copies of a film slide's previous picture / clip */
async function dropMedia(projectId: string, brief: SlideBrief, spec: SlideSpec | null) {
  if (!brief.film) return;
  for (const ref of new Set([spec?.image, spec?.backdrop?.src, brief.film.poster, spec?.voice?.src])) await deleteAsset(projectId, ref);
}

/** Sync without failing the caller (a film step must not fail because its project couldn't be updated). */
export function syncFilmSlidesQuietly(filmId: string): void {
  void syncFilmSlides(filmId).catch((e) => console.warn(`[film] ${filmId}: project slides not updated:`, (e as Error).message));
}

/** The films that have shots but no project yet (the backfill's work list). */
export const unlinkedFilms = () => query<{ id: string; title: string }>(`SELECT f.id, f.title FROM films f WHERE f.project_id IS NULL AND f.plan IS NOT NULL ORDER BY f.created_at`);
