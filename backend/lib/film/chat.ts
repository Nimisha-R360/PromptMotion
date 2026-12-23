import "server-only";
import { directFilm, directImages } from "@agents/film";
import { brandBrief, getBrand } from "@/lib/brand";
import { getFilm, recentCast, updateFilm } from "./data";
import { linkLibrary, mentionedCharacters, withLibrary } from "./library";
import { keepLayoutMatch, needsOtherVoice } from "./plan";
import { syncFilmSlidesQuietly } from "./project-link";
import { creditsLabel, estimateCredits, pictureIsRight, planLanguage, type Film, type FilmPictureChange, type FilmPlan, type FilmSettings, type FilmVideoChange, type FilmVideoFix } from "./types";

/**
 * One turn of the conversation with the AI director, or the art director for pictures (the app's text model, not
 * kie.ai credits): the person's message and the reply are added to the chat, and the plan, title, look, format and
 * length it wrote are saved. Nothing is made here: making anything is a separate step the person approves.
 * "@Name" brings in a character from the person's Characters library (lib/film/library.ts).
 */
export async function chatTurn(filmId: string, message: string, signal?: AbortSignal, fix?: FilmVideoFix, picture?: FilmPictureChange, video?: FilmVideoChange): Promise<Film | null> {
  const film = await getFilm(filmId);
  if (!film) return null;
  // characters from the Characters library: the director reads their names and looks with the message
  const library = await mentionedCharacters(filmId, message);
  const asked = withLibrary(message, library);
  // fixing a video: its first picture stays when it is right (it passed the check, or the person ignored the warning)
  const frame = fix ? film.items.find((i) => i.kind === "frame" && i.target === fix.target && i.chosen && i.status === "done") : undefined;
  const keepFrame = pictureIsRight(frame);
  let turn;
  // the Change box on a picture: the director changes the shot, and the picture is edited (not drawn again); on a
  // video: the director changes the shot, and the video is made again from it
  if (film.kind === "image") turn = await directImages(film, asked, signal, picture);
  else {
    // the team's brand kit (what the brand is, its real app screens) and who starred in the team's recent videos
    const brand = await getBrand();
    const context = { brand: brandBrief(brand), screens: brand.screens, recentCast: film.plan ? [] : await recentCast(film.id) };
    turn = await directFilm(film, asked, signal, fix ? { target: fix.target, keepFrame } : undefined, context, picture, video);
  }
  // … and the plan's characters of the same name get the saved look and picture
  if (turn.plan) turn.plan = await linkLibrary(filmId, turn.plan, library);
  // a place's floor plan the director left as it was stays matched to the place's picture
  if (turn.plan && film.plan) keepLayoutMatch(film.plan, turn.plan);
  const settings: Partial<FilmSettings> = {};
  let reply = turn.reply;
  if (turn.seconds) settings.targetSeconds = turn.seconds;
  if (turn.plan && film.kind === "film") {
    // characters talking, or no narrator at all: the videos' own sound (voices, music, effects) is the soundtrack
    const dialogue = turn.plan.shots.some((s) => s.dialogue.length > 0);
    const narration = turn.plan.shots.some((s) => s.narration.trim());
    if (dialogue || !narration) settings.clipSound = true;
    // the app's own voice speaks English only: narration in another language is read by ElevenLabs (a few credits)
    const switched = narratorFor(turn.plan, film.settings);
    if (switched) {
      Object.assign(settings, switched.settings);
      reply = `${reply} ${switched.note}`.slice(0, 1400);
    }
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
      { role: "assistant", text: reply, at: now, ...(turn.redo.length ? { redo: turn.redo } : {}) },
    ],
  });
  // the film's shots are slides in its project (lib/film/project-link.ts): shots added or removed show there too
  if (turn.plan) syncFilmSlidesQuietly(filmId);
  return saved;
}

/** the narration isn't in English and the free voice is chosen: ElevenLabs reads it instead, and the reply says so */
export function narratorFor(plan: FilmPlan, settings: FilmSettings): { settings: Partial<FilmSettings>; note: string } | null {
  const lines = plan.shots.filter((s) => s.narration.trim());
  if (!lines.length || settings.voiceEngine !== "local" || !needsOtherVoice(plan)) return null;
  const next = { voiceEngine: "elevenlabs" as const, voice: "Sarah" };
  const credits = lines.reduce((t, s) => t + estimateCredits("voice", { ...settings, ...next }, s), 0);
  return {
    settings: next,
    note: `The narration is in ${planLanguage(plan)}, and the app's free voice speaks only English, so ElevenLabs will read it (about ${creditsLabel(credits)}).`,
  };
}
