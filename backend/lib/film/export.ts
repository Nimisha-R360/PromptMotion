import "server-only";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { checkFfmpeg, ffmpeg } from "@/lib/mp4/ffmpeg";
import { brandAsset, getBrand } from "@/lib/brand";
import { filmMusic } from "@/lib/brand-types";
import { chosenItem, filmDir, getFilm } from "./data";
import { FilmError, probeSeconds } from "./generate";
import { graphicBackdrop, renderGraphic } from "./graphic";
import { SILENT_SHOT_SOUND } from "./plan";
import { clipVolume, END_CARD_SECONDS, filterGraph, overlayAss, timeline, VOICE_LEAD, VOICE_TAIL, type TimelineShot } from "./timeline";
import { isScreenShot } from "./types";

/**
 * The finished film: each shot's chosen clip in order (or the brand's app screen it shows), held on its last picture
 * when the narration runs longer, the narration at the start of its shot, the words the app adds (each shot's
 * on-screen words, captions, the small print), the end screen with the brand's logo, the brand's music, a short fade
 * in and out. Free: made on this server with ffmpeg.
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

    const plan = film.plan;
    const brand = await getBrand();
    const shots: TimelineShot[] = [];
    /** ffmpeg's input options for each shot's clip or still picture */
    const clips: string[][] = [];
    const voices: string[] = [];
    const missing: string[] = [];
    const warnings: string[] = [];
    const voiceOf = async (shotId: string, narration: string) => {
      const voice = narration.trim() ? await chosenItem(film.id, "voice", shotId) : null;
      const seconds = voice?.file && fs.existsSync(voice.file) ? ((voice.seconds ? Number(voice.seconds) : null) ?? (await probeSeconds(voice.file)) ?? 0) : 0;
      return { file: voice?.file ?? null, seconds };
    };
    // the brand's music, quiet under voices; without it, the videos' own sound (Veo makes a soft music-like bed) plays
    // quietly under the voice-over, so a shot is never silent after its line or between lines
    const track = filmMusic(brand, film.settings.music);
    const musicFile = track ? await brandAsset(track.id) : null;
    if (track && !musicFile) warnings.push(`The music "${track.name}" is no longer in the brand kit, so the film has none.`);
    const background = film.settings.clipSound || !musicFile;
    for (const shot of plan.shots) {
      if (isScreenShot(shot)) {
        // one of the brand's app screens: a still, as long as the shot or its narration
        const screen = await brandAsset(shot.screen!);
        if (!screen || screen.kind !== "screen") {
          missing.push(shot.title);
          warnings.push(`"${shot.title}" shows an app screen that's no longer in the brand kit, so it was left out. Add the screen again, or ask the director to change the shot.`);
          continue;
        }
        const voice = await voiceOf(shot.id, shot.narration);
        if (shot.narration.trim() && !voice.seconds) warnings.push(`"${shot.title}" has narration but no voice yet, so it's silent.`);
        const length = Math.max(shot.seconds, voice.seconds ? VOICE_LEAD + voice.seconds + VOICE_TAIL : 0);
        shots.push({ clip: length, voice: voice.seconds, narration: shot.narration, clipVolume: 0, still: true, onScreen: shot.onScreen });
        clips.push(["-loop", "1", "-framerate", "30", "-t", length.toFixed(3), "-i", screen.file]);
        if (voice.seconds) voices.push(voice.file!);
        continue;
      }
      // a graphic shot is drawn again with the current design and brand kit (cached: quick and free when nothing
      // changed); the one made in the videos step is the fallback
      let drawn: { file: string; seconds: number } | null = null;
      if (shot.graphic)
        drawn = await renderGraphic(shot.graphic, film.aspect, shot.seconds, { backdrop: await graphicBackdrop(film.id, shot) }).catch((e: unknown) => {
          warnings.push(`The graphic "${shot.title}" couldn't be drawn again (${(e as Error).message.slice(0, 160)}), so the one made earlier is used.`);
          return null;
        });
      const clip = drawn ? { file: drawn.file, seconds: drawn.seconds } : await chosenItem(film.id, "clip", shot.id);
      if (!clip?.file || !fs.existsSync(clip.file)) {
        missing.push(shot.title);
        continue;
      }
      const clipLen = (clip.seconds ? Number(clip.seconds) : null) ?? (await probeSeconds(clip.file));
      if (!clipLen) {
        warnings.push(`The clip of "${shot.title}" can't be read, so it was left out.`);
        continue;
      }
      const voice = await voiceOf(shot.id, shot.narration);
      const voiceLen = voice.seconds;
      if (shot.narration.trim() && !voiceLen) warnings.push(`"${shot.title}" has narration but no voice yet, so it's silent.`);
      const dialogue = shot.dialogue.length > 0;
      // a silent shot's own sound is never played: its piano was asked for only to get past Google's audio filter
      // (plan.ts), and Veo sometimes adds talking to it anyway, in a language of its own choosing
      const piano = !dialogue && "prompt" in clip && clip.prompt.includes(SILENT_SHOT_SOUND);
      const volume = clipVolume({ dialogue, narration: voiceLen > 0, clipSound: background, hasAudio: !piano && (dialogue || background) && (await hasAudio(clip.file)) });
      if (dialogue && !volume) warnings.push(`The video of "${shot.title}" came without sound, so its lines can't be heard. Make it again.`);
      shots.push({ clip: clipLen, voice: voiceLen, narration: shot.narration, clipVolume: volume, onScreen: shot.onScreen, ...(shot.graphic ? { graphic: true } : {}) });
      clips.push(["-i", clip.file]);
      if (voiceLen) voices.push(voice.file!);
    }
    if (!shots.length) throw new FilmError(409, "no_clips", "No shot has a clip yet. Make the clips first.");

    const { entries, total: shotsEnd } = timeline(shots);
    const out = exportFile(film.id);
    const dir = path.dirname(out);
    await fs.promises.mkdir(dir, { recursive: true });

    // the end screen: the closing line on the brand's colour, with its logo (or its name, written large)
    const extra: string[][] = [];
    let next = clips.length + voices.length;
    const logo = plan.endCard ? await brandAsset(brand.logo ?? "") : null;
    const endColor = brand.colors[0] ?? "#111111";
    const endCard = plan.endCard ? { seconds: END_CARD_SECONDS, color: endColor, logo: logo ? next++ : null } : null;
    if (logo) extra.push(["-loop", "1", "-framerate", "30", "-t", String(END_CARD_SECONDS), "-i", logo.file]);
    const total = shotsEnd + (endCard?.seconds ?? 0);

    const talking = shots.some((s) => s.voice > 0 || s.clipVolume >= 1);
    const music = musicFile ? { input: next++, volume: talking ? 0.12 : shots.some((s) => s.clipVolume > 0) ? 0.18 : 0.3 } : null;
    if (musicFile) extra.push(["-stream_loop", "-1", "-t", total.toFixed(3), "-i", musicFile.file]);
    // a clip whose own sound is used is opened a second time for it: reading its picture and its sound from one input
    // stalls ffmpeg for good when the picture waits at a dissolve
    shots.forEach((s, i) => {
      if (s.clipVolume > 0) {
        s.sound = next++;
        extra.push(["-i", clips[i][clips[i].length - 1]]);
      }
    });

    const words = overlayAss({
      aspect: film.aspect,
      shots,
      entries,
      total,
      captions: film.settings.captions,
      note: plan.note ?? "",
      endCard: endCard ? { start: shotsEnd, seconds: endCard.seconds, line: plan.endCard ?? "", name: brand.name, logo: !!logo, color: endColor } : null,
      color: brand.colors[0] ?? null,
    });
    if (words) await fs.promises.writeFile(path.join(dir, "words.ass"), words);
    const { filter, audio } = filterGraph({ shots, entries, total, aspect: film.aspect, captions: words ? "words.ass" : null, styled: true, endCard, music });
    if (!audio) warnings.push("This video has no sound: no voice-over, no spoken lines and no music. Ask the director for a voice-over (the app's own voice is free), or add music to the brand kit.");

    const part = `${out}.part`;
    const enc = ffmpeg(
      [
        ...clips.flat(),
        ...voices.flatMap((f) => ["-i", f]),
        ...extra.flat(),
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
    // a film of a minute takes about a minute here: one that runs far longer is stuck, and is stopped (never spins on)
    const limit = Math.max(180, total * 15) * 1000;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        enc.finish(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            enc.kill();
            reject(new Error(`it took over ${Math.round(limit / 60_000)} minutes and was stopped. Try again; if it happens again, tell the team.`));
          }, limit);
        }),
      ]);
    } catch (e) {
      await fs.promises.rm(part, { force: true });
      throw new FilmError(500, "ffmpeg", `Couldn't put the film together: ${(e as Error).message}`.slice(0, 500));
    } finally {
      clearTimeout(timer);
    }
    await fs.promises.rename(part, out);
    const bytes = (await fs.promises.stat(out)).size;
    return { file: out, seconds: Math.round(total * 10) / 10, bytes, shots: shots.length, missing, warnings };
  } finally {
    exporting.delete(filmId);
  }
}
