import "server-only";
import { directFilm, directImages } from "@agents/film";
import { getFilm, updateFilm } from "./data";
import { linkLibrary, mentionedCharacters, withLibrary } from "./library";
import { syncFilmSlidesQuietly } from "./project-link";
import type { Film, FilmSettings } from "./types";

/**
 * One turn of the conversation with the AI director, or the art director for pictures (the app's text model, not
 * kie.ai credits): the person's message and the reply are added to the chat, and the plan, title, look, format and
 * length it wrote are saved. Nothing is made here: making anything is a separate step the person approves.
 * "@Name" brings in a character from the person's Characters library (lib/film/library.ts).
 */
export async function chatTurn(filmId: string, message: string, signal?: AbortSignal): Promise<Film | null> {
  const film = await getFilm(filmId);
  if (!film) return null;
  // characters from the Characters library: the director reads their names and looks with the message
  const library = await mentionedCharacters(filmId, message);
  const asked = withLibrary(message, library);
  const turn = film.kind === "image" ? await directImages(film, asked, signal) : await directFilm(film, asked, signal);
  // … and the plan's characters of the same name get the saved look and picture
  if (turn.plan) turn.plan = await linkLibrary(filmId, turn.plan, library);
  const settings: Partial<FilmSettings> = {};
  if (turn.seconds) settings.targetSeconds = turn.seconds;
  if (turn.plan && film.kind === "film") {
    // characters talking, or no narrator at all: the videos' own sound (voices, music, effects) is the soundtrack
    const dialogue = turn.plan.shots.some((s) => s.dialogue.length > 0);
    const narration = turn.plan.shots.some((s) => s.narration.trim());
    if (dialogue || !narration) settings.clipSound = true;
  }
  const now = new Date().toISOString();
  const saved = await updateFilm(filmId, {
    // the first message is the film's brief (shown in the list)
    brief: film.brief.trim() ? undefined : message.slice(0, 8000),
    plan: turn.plan ?? undefined,
    title: turn.title ?? undefined,
    style: turn.style ?? undefined,
    aspect: turn.aspect ?? undefined,
    settings,
    say: [
      { role: "user", text: message, at: now },
      { role: "assistant", text: turn.reply, at: now, ...(turn.redo.length ? { redo: turn.redo } : {}) },
    ],
  });
  // the film's shots are slides in its project (lib/film/project-link.ts): shots added or removed show there too
  if (turn.plan) syncFilmSlidesQuietly(filmId);
  return saved;
}
