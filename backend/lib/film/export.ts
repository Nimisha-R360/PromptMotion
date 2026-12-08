import "server-only";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { checkFfmpeg, ffmpeg } from "@/lib/mp4/ffmpeg";
import { chosenItem, filmDir, getFilm } from "./data";
import { FilmError, probeSeconds } from "./generate";
import { captionsSrt, clipVolume, filterGraph, timeline, type TimelineShot } from "./timeline";

/**
 * The finished film: each shot's chosen clip in order, held on its last picture when the narration runs longer,
 * the narration at the start of its shot, captions, a short fade in and out. Free: made on this server with ffmpeg.
 */

export interface FilmExport {
  file: string;
  seconds: number;
  bytes: number;
  shots: number;
  /** shots left out because they have no chosen clip yet (their titles) */
  missing: string[];
  warnings: string[];
}

declare global {
  var __pmFilmExporting: Set<string> | undefined;
}
const exporting = (globalThis.__pmFilmExporting ??= new Set());

const run = promisify(execFile);
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";
async function hasAudio(file: string): Promise<boolean> {
  try {
    const { stdout } = await run(FFPROBE, ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", file], { timeout: 20_000 });
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

export const exportFile = (filmId: string) => path.join(filmDir(filmId), "export", "film.mp4");

export async function exportFilm(filmId: string): Promise<FilmExport> {
  if (exporting.has(filmId)) throw new FilmError(409, "busy", "This film is already being put together.");
  exporting.add(filmId);
  try {
    await checkFfmpeg();
    const film = await getFilm(filmId);
    if (!film) throw new FilmError(404, "not_found", "Film not found");
    if (film.kind === "image") throw new FilmError(409, "not_a_film", "These are pictures, not a film: download each picture instead.");
    if (!film.plan?.shots.length) throw new FilmError(409, "no_plan", "Write the shot list first.");

    const shots: TimelineShot[] = [];
    const clips: string[] = [];
    const voices: string[] = [];
    const missing: string[] = [];
    const warnings: string[] = [];
    for (const shot of film.plan.shots) {
      const clip = await chosenItem(film.id, "clip", shot.id);
      if (!clip?.file || !fs.existsSync(clip.file)) {
        missing.push(shot.title);
        continue;
      }
      const clipLen = (clip.seconds ? Number(clip.seconds) : null) ?? (await probeSeconds(clip.file));
      if (!clipLen) {
        warnings.push(`The clip of "${shot.title}" can't be read, so it was left out.`);
        continue;
      }
      const voice = shot.narration.trim() ? await chosenItem(film.id, "voice", shot.id) : null;
      const voiceLen = voice?.file && fs.existsSync(voice.file) ? ((voice.seconds ? Number(voice.seconds) : null) ?? (await probeSeconds(voice.file)) ?? 0) : 0;
      if (shot.narration.trim() && !voiceLen) warnings.push(`"${shot.title}" has narration but no voice yet, so it's silent.`);
      const dialogue = shot.dialogue.length > 0;
      const volume = clipVolume({ dialogue, narration: voiceLen > 0, clipSound: film.settings.clipSound, hasAudio: (dialogue || film.settings.clipSound) && (await hasAudio(clip.file)) });
      if (dialogue && !volume) warnings.push(`The video of "${shot.title}" came without sound, so its lines can't be heard. Make it again.`);
      shots.push({ clip: clipLen, voice: voiceLen, narration: shot.narration, clipVolume: volume });
      clips.push(clip.file);
      if (voiceLen) voices.push(voice!.file!);
    }
    if (!shots.length) throw new FilmError(409, "no_clips", "No shot has a clip yet. Make the clips first.");

    const { entries, total } = timeline(shots);
    const out = exportFile(film.id);
    const dir = path.dirname(out);
    await fs.promises.mkdir(dir, { recursive: true });
    const srt = film.settings.captions ? captionsSrt(shots, entries) : "";
    if (srt) await fs.promises.writeFile(path.join(dir, "captions.srt"), srt);
    const { filter, audio } = filterGraph({ shots, entries, total, aspect: film.aspect, captions: srt ? "captions.srt" : null });

    const part = `${out}.part`;
    const enc = ffmpeg(
      [
        ...clips.flatMap((f) => ["-i", f]),
        ...voices.flatMap((f) => ["-i", f]),
        "-filter_complex",
        filter,
        "-map",
        "[vout]",
        ...(audio ? ["-map", "[aout]", "-c:a", "aac", "-b:a", "128k"] : []),
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "20",
        "-threads",
        "4",
        "-r",
        "30",
        "-pix_fmt",
        "yuv420p",
        "-colorspace",
        "bt709",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
        part,
      ],
      { cwd: dir },
    );
    try {
      await enc.finish();
    } catch (e) {
      await fs.promises.rm(part, { force: true });
      throw new FilmError(500, "ffmpeg", `Couldn't put the film together: ${(e as Error).message}`.slice(0, 500));
    }
    await fs.promises.rename(part, out);
    const bytes = (await fs.promises.stat(out)).size;
    return { file: out, seconds: Math.round(total * 10) / 10, bytes, shots: shots.length, missing, warnings };
  } finally {
    exporting.delete(filmId);
  }
}
